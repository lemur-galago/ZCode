// Tests of the package run with a temporary home directory.
//
// Local patch (test-home-isolation): the handlers of the protocol and of the CLI, the workflow
// stores and the agent outputs take their default roots from the home directory
// (`~/.zcode/cli/...`), and they build them from the environment alone, without an option that
// names another one. Run against the real home, the suite read the config of the account that
// runs it in 192 tests of 25 files - its MCP servers and settings travel into the app under
// test - and left workflow runs, subagent records and model IO in the real profile. A temporary
// home closes every such reader at once.
//
// os.homedir() reads HOME and USERPROFILE on every call, so a test that points them at a
// directory of its own keeps working (saved-workflows-protocol.test.ts). The account home moves
// along with it: the plugin cache guard (src/app/official-plugin-cache-guard.ts) tells the real
// storage by os.userInfo().homedir precisely so that a substituted HOME does not look like the
// real account, and without this a test runner would seed the plugins of the temporary home and
// start their hosts again. A process that a test spawns carries the home through the
// environment and keeps the real account home, as the e2e tests that pass USERPROFILE
// themselves always had it.
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const PREFIX = "zcode-test-home-";
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const home = mkdtempSync(join(tmpdir(), PREFIX));
process.env.HOME = home;
process.env.USERPROFILE = home;
const userInfo = os.userInfo;
os.userInfo = (() => ({ ...userInfo(), homedir: home })) as typeof os.userInfo;
// The named imports of a built-in module are copies of the functions of the module object.
syncBuiltinESMExports();

// Every file of the suite gets a worker of its own, and the worker is terminated at the end of
// the file instead of exiting: the home goes with the last hook of the file. What a test left
// open (watchers, hosts of plugins) stays behind, and a later run sweeps it once it is a day old.
afterAll(() => remove(home));
for (const name of readdirSync(tmpdir())) {
  if (!name.startsWith(PREFIX)) continue;
  const path = join(tmpdir(), name);
  try {
    if (Date.now() - statSync(path).mtimeMs > STALE_AFTER_MS) remove(path);
  } catch {
    // Gone with another worker of the same run, or still in use.
  }
}

function remove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Held by a handle of this test; the sweep of a later run takes it.
  }
}
