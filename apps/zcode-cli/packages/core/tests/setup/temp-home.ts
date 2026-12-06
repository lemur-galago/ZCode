// Tests of the package run with a temporary home directory: the same as
// tests/setup/temp-home.ts of bootstrap, which explains it.
//
// Local patch (test-home-isolation): a runtime of a test writes the model IO of its session
// into the rollout directory of the home directory, and a test reads the workflows of the home,
// so the suite left files of test sessions in the real profile. The temporary home takes them.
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
// open (watchers, handles) stays behind, and a later run sweeps it once it is a day old.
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
