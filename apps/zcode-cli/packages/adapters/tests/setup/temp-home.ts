// Tests of the package run with a temporary home directory: the same as
// tests/setup/temp-home.ts of bootstrap, which explains it.
//
// Local patch (test-home-isolation): this suite starts no application, but its stores take their
// default roots from the home directory as well. Measured with a probe before this file: the
// suite read the credentials of the account (~/.zcode/v2/credentials.json) in seven files and
// rewrote the file dozens of times from the tests of the MCP configuration, wrote the model IO
// of its test sessions into the real rollout directory - where the rotation of the product keeps
// three files and so pushed out the model IO of real sessions - and appended its lines to the
// real log. All of it goes to the temporary home now.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const PREFIX = "zcode-test-home-";
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const home = mkdtempSync(join(tmpdir(), PREFIX));
// The profile of an account always has its data directory - the application makes it at startup,
// and the stores of the credentials and of the OAuth leases make their lock directories in it
// without their parents. Without it nineteen tests of the MCP configuration fail on a fresh home.
mkdirSync(join(home, ".zcode", "v2"), { recursive: true });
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
