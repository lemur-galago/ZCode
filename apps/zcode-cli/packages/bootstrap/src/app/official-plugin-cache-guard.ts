import { userInfo } from "node:os";
import { resolve, sep } from "node:path";

// Local patch (plugin-cache-test-isolation): the seed of the official plugins writes into the
// storage root it is given, and the runtime manifest it writes names the entry point of the
// current process (see officialPluginHostPrefixArgs). Under a test runner that entry point is the
// runner's own worker, so a test that leaves its storage root at the real one writes the command
// line of the runner into the cache of the user - and every session that follows fails these
// plugins with "Connection closed". A test runner process therefore does not seed a storage root
// under the home directory of the account at all. A root under a temporary or another directory
// is seeded as before, so the tests of the seed itself keep what they test.

/** Whether a test runner runs this process: a file of node:test, or a worker of vitest. */
export function isTestRunnerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NODE_TEST_CONTEXT || env.VITEST || env.VITEST_WORKER_ID);
}

/**
 * The home directory of the account. Unlike homedir() it does not follow HOME and USERPROFILE: a
 * test that points them at a temporary directory must not make that directory look like the real
 * one. Undefined when the system names none.
 */
export function accountHomeDirectory(): string | undefined {
  try {
    const home = userInfo().homedir;
    return home ? resolve(home) : undefined;
  } catch {
    return undefined;
  }
}

function isWithin(path: string, root: string): boolean {
  const fold = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const outer = fold(root.endsWith(sep) ? root : `${root}${sep}`);
  const inner = fold(path);
  return inner === fold(root) || inner.startsWith(outer);
}

/**
 * Whether the seed of the official plugins must leave the storage root alone: a test runner runs
 * this process, and the root lies in the .zcode of the account's home directory. When the system
 * names no home directory the root is left to the seed: nothing is known about it then, and the
 * tests that seed a fixture must not fail for that.
 */
export function isTestRunnerOnUserStorage(
  storageRoot: string,
  options: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): boolean {
  if (!isTestRunnerProcess(options.env ?? process.env)) return false;
  const homeDir = options.homeDir ?? accountHomeDirectory();
  if (homeDir === undefined) return false;
  return isWithin(resolve(storageRoot), resolve(homeDir, ".zcode"));
}
