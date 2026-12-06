import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConfig, type ConfigResult } from "@zcode/adapters/config";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import type { AgentRuntimeConfig } from "@zcode/core";
import type {
  Logger,
  ModelRequest,
  PluginLoadOutcome,
  PluginPort,
} from "@zcode/contracts";
import { createOfficialPluginPreparation } from "../src/app/bundled-plugins.js";
import { createAppMcpConfigurationSource } from "../src/app/dynamic-mcp-config.js";
import { createAppSkillPort } from "../src/app/dynamic-skill-catalog.js";
import {
  accountHomeDirectory,
  isTestRunnerOnUserStorage,
  isTestRunnerProcess,
  pluginStorageRootForTestRunner,
} from "../src/app/official-plugin-cache-guard.js";
import { resolveStartupPlugins } from "../src/app/startup-marks.js";
import { resolveZCodePlugins } from "../src/plugins.js";
import {
  closeOpenedApps,
  createRegistryBackedTestApp,
} from "./helpers/registry-backed-test-app.js";

const ACCOUNT_HOME = process.platform === "win32" ? "C:\\Users\\someone" : "/home/someone";
const RUNNER_ENV = { NODE_TEST_CONTEXT: "child-v8" };
const USAGE = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

const EMPTY_OUTCOME: PluginLoadOutcome = {
  commandRoots: [],
  diagnostics: [],
  hooks: {},
  mcpServers: {},
  plugins: [],
  skillRoots: [],
};

/** A discovery port that reads nothing and only remembers the storage root it was handed. */
function recordingDiscovery(seen: Array<string | undefined>): PluginPort {
  return {
    async discoverPlugins(request) {
      seen.push(request.storageRoot);
      return EMPTY_OUTCOME;
    },
  };
}

/** A storage root under the .zcode of the account that nothing creates: the readers only name it. */
function userStorageProbe(accountHome: string): string {
  return join(
    accountHome,
    ".zcode",
    "cli",
    "plugins",
    "zcode-plugin-cache-guard-probe",
    "storage",
  );
}

/** The plugin hosts this process has started and not stopped, by command line. */
function pluginHosts(): string[] {
  const handles = (
    process as unknown as { _getActiveHandles(): unknown[] }
  )._getActiveHandles();
  return handles
    .filter(
      (handle): handle is { spawnargs: string[] } =>
        typeof handle === "object" &&
        handle !== null &&
        Array.isArray((handle as { spawnargs?: unknown }).spawnargs),
    )
    .map((child) => child.spawnargs.join(" "))
    .filter((commandLine) => commandLine.includes("__zcode-plugin-host"));
}

describe("official plugin cache guard", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("knows a file of node:test and a worker of vitest for a test runner process", () => {
    expect(isTestRunnerProcess({ NODE_TEST_CONTEXT: "child-v8" })).toBe(true);
    expect(isTestRunnerProcess({ VITEST: "true" })).toBe(true);
    expect(isTestRunnerProcess({ VITEST_WORKER_ID: "1" })).toBe(true);
    expect(isTestRunnerProcess({ NODE_ENV: "test" })).toBe(false);
    expect(isTestRunnerProcess({})).toBe(false);
  });

  it("protects the .zcode of the real home under a test runner, and only then", () => {
    const userStorage = join(ACCOUNT_HOME, ".zcode", "cli", "plugins");
    const guard = { homeDir: ACCOUNT_HOME };
    expect(isTestRunnerOnUserStorage(userStorage, { ...guard, env: RUNNER_ENV })).toBe(true);
    expect(isTestRunnerOnUserStorage(join(ACCOUNT_HOME, ".zcode"), { ...guard, env: RUNNER_ENV })).toBe(
      true,
    );
    expect(isTestRunnerOnUserStorage(userStorage, { ...guard, env: {} })).toBe(false);
  });

  it("leaves a storage root under a temporary or another directory to the seed", () => {
    const guard = { env: RUNNER_ENV, homeDir: ACCOUNT_HOME };
    const fixture = (base: string) => join(base, ".zcode", "cli", "plugins");
    expect(isTestRunnerOnUserStorage(fixture(join(tmpdir(), "zcode-fixture")), guard)).toBe(false);
    expect(isTestRunnerOnUserStorage(fixture(join(ACCOUNT_HOME, "projects", "fixture")), guard)).toBe(
      false,
    );
    // A directory that only shares the prefix is not the .zcode of the account.
    expect(
      isTestRunnerOnUserStorage(fixture(join(ACCOUNT_HOME, ".zcode-fixture")), guard),
    ).toBe(false);
  });

  it("names the home of the account, whatever HOME and USERPROFILE say", () => {
    const accountHome = accountHomeDirectory();
    if (accountHome === undefined) return;
    vi.stubEnv("HOME", tmpdir());
    vi.stubEnv("USERPROFILE", tmpdir());
    expect(homedir()).not.toBe(accountHome);
    expect(accountHomeDirectory()).toBe(accountHome);
  });

  it("seeds nothing into the .zcode of the real home from a test runner", async () => {
    const accountHome = accountHomeDirectory();
    if (accountHome === undefined) return;
    const probe = join(accountHome, ".zcode", "cli", "plugins", "zcode-plugin-cache-guard-probe");
    const preparation = createOfficialPluginPreparation();
    try {
      expect(await preparation.prepare({ storageRoot: probe })).toEqual([]);
      expect(existsSync(probe)).toBe(false);
    } finally {
      await preparation.dispose();
      await rm(probe, { recursive: true, force: true });
    }
  });

  it("names a test runner a plugin storage root that holds nothing", () => {
    const guard = { env: RUNNER_ENV, homeDir: ACCOUNT_HOME };
    const userStorage = join(ACCOUNT_HOME, ".zcode", "cli", "plugins");
    const hidden = pluginStorageRootForTestRunner(userStorage, guard);
    expect(hidden).not.toBe(userStorage);
    expect(isTestRunnerOnUserStorage(hidden, guard)).toBe(false);
    // Two levels below the temporary directory: the loaders that watch the commit points of the
    // plugins find no directory to watch there, and do not watch that directory itself.
    expect(dirname(dirname(resolve(hidden)))).toBe(resolve(tmpdir()));
    // A fixture keeps its own root, and outside a test runner nothing changes.
    const fixture = join(tmpdir(), "zcode-fixture", ".zcode", "cli", "plugins");
    expect(pluginStorageRootForTestRunner(fixture, guard)).toBe(fixture);
    expect(pluginStorageRootForTestRunner(userStorage, { ...guard, env: {} })).toBe(userStorage);
  });

  it("hands the discovery of the CLI subcommands no plugin storage of the real home", async () => {
    const accountHome = accountHomeDirectory();
    if (accountHome === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "zcode-plugin-guard-"));
    const probe = userStorageProbe(accountHome);
    const seen: Array<string | undefined> = [];
    try {
      await resolveZCodePlugins({
        pluginDiscovery: recordingDiscovery(seen),
        pluginStorageRoot: probe,
        skipUserConfig: true,
        workingDirectory: root,
      });
      expect(seen).toEqual([pluginStorageRootForTestRunner(probe)]);
      expect(existsSync(dirname(probe))).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("hands the discovery of the App no plugin storage of the real home", async () => {
    const accountHome = accountHomeDirectory();
    if (accountHome === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "zcode-plugin-guard-"));
    const probe = userStorageProbe(accountHome);
    const seen: Array<string | undefined> = [];
    try {
      await resolveStartupPlugins({
        cliStorageRoot: root,
        configResult: createConfig({ env: {}, skipUserConfig: true, workingDirectory: root }),
        env: {},
        options: { pluginDiscovery: recordingDiscovery(seen), pluginStorageRoot: probe },
        startupTimer: { mark() {} } as unknown as Parameters<
          typeof resolveStartupPlugins
        >[0]["startupTimer"],
        workingDirectory: root,
      });
      expect(seen).toEqual([pluginStorageRootForTestRunner(probe)]);
      expect(existsSync(dirname(probe))).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("hands the loaders of the MCP configuration and of the skill catalog the same root", async () => {
    const accountHome = accountHomeDirectory();
    if (accountHome === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "zcode-plugin-guard-"));
    const probe = userStorageProbe(accountHome);
    const seen: string[] = [];
    // The loaders read nothing else of the options of an App.
    const options = {
      pluginStorageRoot: probe,
      providerRegistry: undefined as never,
      skipUserConfig: true,
    };
    const configResult = createConfig({ env: {}, skipUserConfig: true, workingDirectory: root });
    const logger = { warn: vi.fn(), debug: vi.fn() } as unknown as Logger;
    try {
      await createAppMcpConfigurationSource({
        options: {
          ...options,
          mcpConfigSourceRegistry: {
            async acquire(sourceOptions) {
              seen.push(sourceOptions.pluginStorageRoot);
              return {} as never;
            },
            close() {},
          },
        },
        configResult,
        runtimeFeatures: {} as AgentRuntimeConfig["runtimeFeatures"],
        pluginOutcome: { plugins: [] } as unknown as PluginLoadOutcome,
        builtInMcpServers: {},
        cliStorageRoot: root,
        workingDirectory: root,
        logger,
      });
      const skillPort = await createAppSkillPort({
        options: {
          ...options,
          skillCatalogSourceRegistry: {
            async acquire(sourceOptions) {
              seen.push(sourceOptions.pluginStorageRoot);
              return { getSnapshot: () => ({}) as never, flush: async () => {}, close() {} };
            },
            close() {},
          },
        },
        configResult,
        pluginOutcome: EMPTY_OUTCOME,
        bundledSkillRoots: [],
        cliStorageRoot: root,
        workingDirectory: root,
        logger,
      });
      skillPort.close();
      expect(seen).toEqual([
        pluginStorageRootForTestRunner(probe),
        pluginStorageRootForTestRunner(probe),
      ]);
      expect(existsSync(dirname(probe))).toBe(false);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("starts an App of a test runner with no plugin and no host of the real home", async () => {
    // The App leaves its storage at the real profile. On a machine where the account has no
    // plugins installed this holds with nothing to hide.
    const root = await mkdtemp(join(tmpdir(), "zcode-plugin-guard-app-"));
    const sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
    const requests: ModelRequest[] = [];
    try {
      const app = await createRegistryBackedTestApp({
        env: {},
        skipUserConfig: true,
        modelExecutor: {
          async generateText(request) {
            requests.push(request);
            return { finishReason: "stop", text: "ok", usage: USAGE } as never;
          },
        },
        runtimeConfig: { workingDirectory: root },
        sessionStore,
      });
      await app.submitPrompt("hello");
      const tools = (requests.at(-1)?.tools ?? []).map((tool) => tool.name);
      expect(tools.filter((name) => name.startsWith("mcp__plugin_"))).toEqual([]);
      expect(pluginHosts()).toEqual([]);
    } finally {
      await closeOpenedApps();
      sessionStore.close();
      await rm(root, { force: true, maxRetries: 20, recursive: true, retryDelay: 50 });
    }
  });
});
