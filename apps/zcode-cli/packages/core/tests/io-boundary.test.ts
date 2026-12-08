import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const allowedNetworkBoundaryFiles = new Set([
  "packages/adapters/src/auth/localhost-callback.ts",
  "packages/adapters/src/http/index.ts",
  // 仅使用 node:http 的状态码/类型，不执行网络请求。
  "packages/adapters/src/http/public-egress-policy.ts",
  // 通过调用方注入的 fetch 执行正式 Adapter 网络边界。
  "packages/adapters/src/model/model-option-map-fetch.ts",
  // 模型执行层只调用装配后的 ProviderFetch；已有响应头观测器不是新的全局网络出口。
  "packages/adapters/src/model/model-execution.ts",
  "packages/adapters/src/model/provider-endpoint-routing-fetch.ts",
  // 只读 node:http 的 IncomingMessage 类型，把已到手的响应交给 http/index.ts 与 proxy-fetch.ts，不发请求。
  "packages/adapters/src/network/incoming-response.ts",
  "packages/adapters/src/network/proxy-fetch.ts",
  // MCP 的局部 fetch 由 createNetworkProxyFetch 注入，仅包裹网络观测范围，不直接使用全局 fetch。
  "packages/adapters/src/mcp/network.ts",
  // Local patch (upstream-stale-tests): a local listener (createServer on a UDS or a named pipe)
  // whose upstream requests use the fetch injected by the caller, like localhost-callback.ts;
  // the entry was never added when the file was, so the test reported the file on every host.
  "packages/bootstrap/src/official-command-endpoint/endpoint.ts",
  "packages/cli/src/provider-runtime-env.ts",
  // WebFetch 工具只读取 node:http 状态码，真实请求由注入的执行端口完成。
  "packages/core/src/tool/handlers/webfetch.ts",
]);

async function collectTypeScriptFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTypeScriptFiles(path)));
      continue;
    }
    if (entry.isFile() && path.endsWith(".ts")) {
      files.push(path);
    }
  }

  return files;
}

describe("core I/O boundaries", () => {
  it("keeps file tools and context assembly free of direct host I/O", async () => {
    const files = [
      "packages/core/src/runtime.ts",
      "packages/core/src/context/sections/request-user-context.ts",
      "packages/core/src/tool/handlers/read.ts",
      "packages/core/src/tool/handlers/write.ts",
      "packages/core/src/tool/handlers/edit.ts",
      "packages/core/src/tool/handlers/skill.ts",
    ];

    for (const file of files) {
      const content = await readFile(join(repoRoot, file), "utf8");
      expect(content, file).not.toMatch(
        /from\s+["'](?:node:fs|node:fs\/promises|fs\/promises)["']/,
      );
      expect(content, file).not.toMatch(/process\.(?:cwd|env|platform)/);
    }
  });

  it("keeps in-process HTTP egress behind adapter network boundaries", async () => {
    const packageSourceRoots = [
      "packages/adapters/src",
      "packages/bootstrap/src",
      "packages/cli/src",
      "packages/contracts/src",
      "packages/core/src",
      "packages/tui/src",
    ];
    const files = (
      await Promise.all(
        packageSourceRoots.map((root) => collectTypeScriptFiles(join(repoRoot, root))),
      )
    ).flat();
    // Local patch (windows-workspace-tests): opening an uncached file costs milliseconds on a
    // slow disk, and 1500 awaited opens one after another reached the default timeout in a full
    // run; the same files are read concurrently, and the scan gets a timeout that covers a cold
    // file cache under the load of a whole suite.
    const contents = await Promise.all(files.map((file) => readFile(file, "utf8")));
    const violations: string[] = [];

    for (const [index, file] of files.entries()) {
      // Local patch (windows-workspace-tests): relative() keeps the native separator on Windows,
      // while the allow-list is written with "/", so without the split nothing on it ever matched.
      const relativePath = relative(repoRoot, file).split(sep).join("/");
      if (allowedNetworkBoundaryFiles.has(relativePath)) {
        continue;
      }

      const content = contents[index]!;
      if (
        /\bfetch\s*\(/.test(content) ||
        /\bhttps?\.request\s*\(/.test(content) ||
        /from\s+["']node:https?["']/.test(content)
      ) {
        violations.push(relativePath);
      }
    }

    expect(violations).toEqual([]);
  }, 30_000);
});
