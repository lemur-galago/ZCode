// Tests of the package run with a temporary home directory: the same as
// tests/setup/temp-home.ts of bootstrap, which explains it. The suite runs under node --test,
// where a process exits on its own, so the home goes with the exit of the process.
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";

const PREFIX = "zcode-test-home-";
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const home = mkdtempSync(join(tmpdir(), PREFIX));
process.env.HOME = home;
process.env.USERPROFILE = home;
const userInfo = os.userInfo;
os.userInfo = (() => ({ ...userInfo(), homedir: home })) as typeof os.userInfo;
// The named imports of a built-in module are copies of the functions of the module object.
syncBuiltinESMExports();

process.on("exit", () => remove(home));
for (const name of readdirSync(tmpdir())) {
  if (!name.startsWith(PREFIX)) continue;
  const path = join(tmpdir(), name);
  try {
    if (Date.now() - statSync(path).mtimeMs > STALE_AFTER_MS) remove(path);
  } catch {
    // Gone with another process of the same run, or still in use.
  }
}

function remove(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Held by a handle of this test; the sweep of a later run takes it.
  }
}
