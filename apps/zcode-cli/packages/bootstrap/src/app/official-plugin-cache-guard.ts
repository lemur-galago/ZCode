import { tmpdir, userInfo } from "node:os";
import { join, resolve, sep } from "node:path";

// Local patch (plugin-cache-test-isolation): the seed of the official plugins writes into the
// storage root it is given, and the runtime manifest it writes names the entry point of the
// current process (see officialPluginHostPrefixArgs). Under a test runner that entry point is the
// runner's own worker, so a test that leaves its storage root at the real one writes the command
// line of the runner into the cache of the user - and every session that follows fails these
// plugins with "Connection closed". A test runner process therefore does not seed a storage root
// under the home directory of the account at all. A root under a temporary or another directory
// is seeded as before, so the tests of the seed itself keep what they test.
//
// The plugins of the user are not read by a test runner either. The discovery of the app and of
// the CLI subcommands and the loaders of the MCP configuration and of the skill catalog read them
// from the plugin storage root, so a test that left its storage at the real profile listed the
// plugins the user had installed and started their hosts: the outcome of the test depended on that
// profile, and the test ran the code of these plugins. Under a test runner these readers get a
// root that holds nothing (see pluginStorageRootForTestRunner).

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

/**
 * The root the plugins of the user are read from: by the discovery of the app and of the CLI
 * subcommands, and by the loaders of the MCP configuration and of the skill catalog. Under a test
 * runner the .zcode of the account holds none for them - a root that does not exist is named
 * instead, and every reader finds nothing there, as on a machine without a profile. The plugins
 * the user has installed are neither read nor started by a test then. A root under a temporary or
 * another directory is read as before, and outside a test runner nothing changes.
 *
 * The root lies two levels below the temporary directory. Its parent does not exist either, so
 * the loaders that watch the commit points of the plugins find no directory to watch there and
 * do not watch the temporary directory itself; the private options file that lies next to every
 * storage root is not a file of that directory either.
 */
export function pluginStorageRootForTestRunner(
  storageRoot: string,
  options: { env?: NodeJS.ProcessEnv; homeDir?: string } = {},
): string {
  if (!isTestRunnerOnUserStorage(storageRoot, options)) return storageRoot;
  return join(tmpdir(), "zcode-test-runner", "plugins");
}
