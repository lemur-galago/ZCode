import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOfficialPluginPreparation } from "../src/app/bundled-plugins.js";
import {
  accountHomeDirectory,
  isTestRunnerOnUserStorage,
  isTestRunnerProcess,
} from "../src/app/official-plugin-cache-guard.js";

const ACCOUNT_HOME = process.platform === "win32" ? "C:\\Users\\someone" : "/home/someone";
const RUNNER_ENV = { NODE_TEST_CONTEXT: "child-v8" };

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
});
