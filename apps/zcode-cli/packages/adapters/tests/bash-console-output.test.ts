// Local patch (shell-own-console): the Bash tool hands the output file to the shell as a
// descriptor, and libuv leaves CREATE_NO_WINDOW out whenever a descriptor is inherited, so
// on Windows the shell and everything it started lived in the console of the terminal of the
// host - a browser started by a script wrote its log over the screen of the TUI. The command
// opens the file itself now and the shell runs in a console of its own. Nothing here writes
// to the console of the runner: the probes only read which processes are attached to it.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { NodeExecutionAdapter } from "../src/exec/node-execution-adapter.js";
import { resolveWindowsGitBashShell } from "../src/exec/bash-shell-provider.js";
import type { ResolvedSpawnCommand } from "../src/exec/execution-command.js";
import { commandWritingOutputFile } from "../src/exec/shell-console-output.js";
import type { ExecutionRequest, ExecutionShellSelection } from "@zcode/contracts";

const installedPowerShell = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const powershell =
  process.platform === "win32"
    ? existsSync(installedPowerShell)
      ? installedPowerShell
      : "powershell.exe"
    : undefined;

const gitBashPath =
  process.platform === "win32" ? await resolveWindowsGitBashShell(process.env) : undefined;
const shells: ExecutionShellSelection[] =
  process.platform === "win32"
    ? [
        {
          dialect: "cmd",
          path: process.env.ComSpec ?? "cmd.exe",
          display: { name: "CMD" },
          source: "user-config",
        },
        ...(gitBashPath
          ? [
              {
                dialect: "git-bash" as const,
                path: gitBashPath,
                display: { name: "Git Bash" },
                source: "user-config" as const,
              },
            ]
          : []),
      ]
    : [];

const PROBE_EXIT = 7;
const typeDefinition = [
  "using System;",
  "using System.Runtime.InteropServices;",
  "namespace ZCodeConsole",
  "{",
  "  public static class Native",
  "  {",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    public static extern uint GetConsoleProcessList(uint[] processList, uint count);",
  "  }",
  "}",
].join("\n");
// The probe is compiled once and loaded by path: a compile costs seconds in every process.
const buildProbe = [
  "$source = Get-Content -LiteralPath $env:ZCODE_CONSOLE_SOURCE -Raw",
  "Add-Type -TypeDefinition $source -OutputAssembly $env:ZCODE_CONSOLE_NATIVE -OutputType Library",
].join("\r\n");
const consoleProbe = [
  "# Reports the processes attached to the console of this process. Reads the console and writes nothing to it.",
  "Add-Type -Path $env:ZCODE_CONSOLE_NATIVE",
  "$list = New-Object uint32[] 4096",
  "$count = [ZCodeConsole.Native]::GetConsoleProcessList($list, 4096)",
  "$members = for ($i = 0; $i -lt $count; $i++) { [string]$list[$i] }",
  '[Console]::Out.Write("console:" + ($members -join ",") + [Environment]::NewLine)',
  "[Console]::Out.Flush()",
  '[Console]::Error.Write("stderr-marker" + [Environment]::NewLine)',
  "[Console]::Error.Flush()",
  `exit ${PROBE_EXIT}`,
].join("\r\n");
const fileProbe = `const fs = require('node:fs');
process.stdout.write('file:' + fs.fstatSync(1).isFile() + ':' + fs.fstatSync(2).isFile() + '\\n');
process.stdout.write('pids:' + process.pid + ',' + process.ppid + '\\n');
const started = Date.now();
const timer = setInterval(() => {
  if (!fs.existsSync(process.env.PROBE_RELEASE) && Date.now() - started < 20000) return;
  clearInterval(timer);
  process.stdout.write('released\\n');
}, 10);`;

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.restoreAllMocks();
});

let nativeRoot: string | undefined;
let native: string | undefined;
let probe: string | undefined;
let probeBuilt = false;
beforeAll(async () => {
  if (process.platform !== "win32" || powershell === undefined) return;
  const root = await mkdtemp(join(tmpdir(), "zcode-console-native-"));
  nativeRoot = root;
  native = join(root, "ZCodeConsole.dll");
  probe = join(root, "console.ps1");
  await writeFile(join(root, "Native.cs"), typeDefinition);
  await writeFile(join(root, "build.ps1"), buildProbe);
  await writeFile(probe, consoleProbe);
  probeBuilt =
    spawnSync(
      powershell,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "build.ps1")],
      {
        env: {
          ...process.env,
          ZCODE_CONSOLE_NATIVE: native,
          ZCODE_CONSOLE_SOURCE: join(root, "Native.cs"),
        },
        stdio: "ignore",
        timeout: 60_000,
      },
    ).status === 0;
}, 90_000);
afterAll(async () => {
  if (nativeRoot) await rm(nativeRoot, { recursive: true, force: true });
});

function consoleMembers(text: string): number[] {
  const line = text.split(/\r?\n/u).find((candidate) => candidate.startsWith("console:"));
  if (line === undefined) return [];
  return line
    .slice("console:".length)
    .split(",")
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => a - b);
}

/** The processes attached to the console of the runner, read by a probe that shares it:
 * it is started with a descriptor in its stdio, which keeps it in the console of the parent. */
function consoleOfTheRunner(): { members: number[]; ran: boolean } {
  const log = `${probe}.${process.pid}.log`;
  const output = openSync(log, "w");
  let status: number | null = null;
  try {
    status =
      spawnSync(powershell!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", probe!], {
        env: { ...process.env, ZCODE_CONSOLE_NATIVE: native },
        stdio: ["ignore", output, output],
        timeout: 30_000,
      }).status ?? null;
  } finally {
    closeSync(output);
  }
  const text = readFileSync(log, "utf8");
  rmSync(log, { force: true });
  return { members: consoleMembers(text), ran: status === PROBE_EXIT };
}

async function fixture(shell: ExecutionShellSelection) {
  const root = await mkdtemp(join(tmpdir(), "zcode-own-console-"));
  const cwd = join(root, "work");
  await mkdir(cwd);
  const script = join(cwd, "file-probe.cjs");
  const release = join(cwd, "release");
  await writeFile(script, fileProbe);
  const adapter = new NodeExecutionAdapter({ outputRootDir: root });
  cleanup.push(async () => {
    await writeFile(release, "release").catch(() => undefined);
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  });
  const request: ExecutionRequest = {
    command: {
      mode: "shell",
      shellProfile: "posix-bash",
      shellOverride: shell,
      command:
        shell.dialect === "cmd"
          ? '"%PROBE_NODE%" "%PROBE_SCRIPT%" && powershell -NoProfile -ExecutionPolicy Bypass -File "%PROBE_CONSOLE%"'
          : '"$PROBE_NODE" "$PROBE_SCRIPT" && powershell -NoProfile -ExecutionPolicy Bypass -File "$PROBE_CONSOLE"',
    },
    cwd,
    timeoutMs: 30_000,
    env: {
      set: {
        PROBE_CONSOLE: probe!,
        PROBE_NODE: process.execPath,
        PROBE_RELEASE: release,
        PROBE_SCRIPT: script,
        ZCODE_CONSOLE_NATIVE: native!,
      },
    },
    outputLimit: {
      maxInlineBytes: 30_000,
      maxArtifactBytes: 64 * 1024 ** 2,
      persistOutput: "always",
    },
    trace: {
      traceId: randomUUID() as NonNullable<ExecutionRequest["trace"]>["traceId"],
      sessionId: "probe" as NonNullable<ExecutionRequest["trace"]>["sessionId"],
      attributes: { toolCallId: "own-console" },
    },
  };
  return {
    adapter,
    outputPath: join(root, "probe", "own-console-stdout.log"),
    release,
    request,
  };
}

describe("the command that writes the output file itself", () => {
  const env = { ComSpec: "C:\\Windows\\system32\\cmd.exe" };
  const bash: ResolvedSpawnCommand = {
    args: ["-c", "-l", "echo first\necho second"],
    cwdDialect: "git-bash",
    file: "C:\\Program Files\\Git\\bin\\bash.exe",
    shell: false,
    usesLoginShell: true,
  };

  it("makes a bash command open the file before anything else runs", () => {
    const written = commandWritingOutputFile({
      command: bash,
      env,
      outputFile: "C:\\Users\\a b\\It's\\out.log",
    });
    expect(written).toEqual({
      ...bash,
      args: ["-c", "-l", "exec 1>>'C:/Users/a b/It'\\''s/out.log' 2>&1\necho first\necho second"],
    });
    expect(bash.args.at(-1)).toBe("echo first\necho second");
  });

  it("runs a cmd command in a second cmd.exe that writes the file", () => {
    const command: ResolvedSpawnCommand = {
      args: [],
      cwdDialect: "cmd",
      file: 'echo (a) "b" && dir',
      shell: "C:\\Windows\\system32\\cmd.exe",
    };
    expect(
      commandWritingOutputFile({ command, env, outputFile: "C:\\out\\direct-stdout.log" }),
    ).toEqual({
      ...command,
      file: '"C:\\Windows\\system32\\cmd.exe" /d /s /c "echo (a) "b" && dir" 1>>"C:\\out\\direct-stdout.log" 2>&1',
    });
  });

  it("takes cmd.exe from ComSpec when the command asks for the default shell", () => {
    const command: ResolvedSpawnCommand = {
      args: [],
      cwdDialect: "cmd",
      file: "echo hi",
      shell: true,
    };
    expect(commandWritingOutputFile({ command, env, outputFile: "C:\\o.log" })?.file).toBe(
      '"C:\\Windows\\system32\\cmd.exe" /d /s /c "echo hi" 1>>"C:\\o.log" 2>&1',
    );
  });

  it("leaves a command that is not started by a shell alone", () => {
    const executable: ResolvedSpawnCommand = {
      args: ["script.js"],
      cwdDialect: "cmd",
      file: "node.exe",
      shell: false,
    };
    const shim: ResolvedSpawnCommand = {
      args: ["/d", "/s", "/c", "echo hi"],
      cwdDialect: "cmd",
      file: "cmd.exe",
      shell: false,
    };
    const plain: ResolvedSpawnCommand = { ...bash, args: ["--version"] };
    for (const command of [executable, shim, plain]) {
      expect(commandWritingOutputFile({ command, env, outputFile: "C:\\o.log" })).toBeUndefined();
    }
  });
});

describe.skipIf(process.platform !== "win32" || powershell === undefined)(
  "a command of the Bash tool and the console of its host",
  () => {
    describe.each(shells)("direct Bash $display.name", (shell) => {
      it("runs in a console of its own and still writes the output file", async (ctx) => {
        if (!probeBuilt) {
          // The probe of the console could not be built on this host.
          ctx.skip();
          return;
        }
        const { members: before, ran } = consoleOfTheRunner();
        if (!ran || !before.includes(process.pid)) {
          // The runner has no console to share: nothing tells the old way from the new one.
          ctx.skip();
          return;
        }
        const { adapter, outputPath, release, request } = await fixture(shell);

        const running = adapter.run(request);
        const held = await vi.waitFor(
          async () => {
            const text = await readFile(outputPath, "utf8");
            expect(text).toContain("pids:");
            return text;
          },
          { timeout: 20_000 },
        );
        // While the script holds the command, its processes are already up: none of them has
        // joined the console of the runner.
        const [scriptPid, shellPid] = held
          .match(/^pids:(\d+),(\d+)/mu)!
          .slice(1)
          .map(Number);
        const during = consoleOfTheRunner().members;
        expect(during).toContain(process.pid);
        expect(during).not.toContain(scriptPid);
        expect(during).not.toContain(shellPid);
        await writeFile(release, "release");
        const result = await running;

        expect(result.exitCode).toBe(PROBE_EXIT);
        const reported = consoleMembers(result.stdout.text);
        expect(reported.length).toBeGreaterThan(0);
        expect(reported).not.toContain(process.pid);
        expect(result.stdout.text).toContain("file:true:true");
        expect(result.stdout.text).toContain("stderr-marker");
        expect(await readFile(outputPath, "utf8")).toBe(result.stdout.text);
      });
    });
  },
);
