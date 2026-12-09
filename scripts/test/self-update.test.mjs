import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// The self-update of the fork: `zcode update`, the daily check and the installer on a checkout
// whose history the server rewrote (the fork puts its commits under every new upstream release
// again and pushes with force, so every other checkout keeps the former history).
// Every case works on throwaway repositories and a fake CLI; nothing is installed for real.
// Run: node --test scripts/test/self-update.test.mjs
const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
const GIT_IDENTITY = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.autocrlf=false",
];
const BACKUP_BRANCH = "backup-before-update";

// Stands in for scripts/install.ps1 in a checkout: records the commit it ran from and exits.
const FAKE_INSTALLER = [
  "param($InstallDir)",
  "New-Item -ItemType Directory -Force $InstallDir | Out-Null",
  "$commit = & git -C (Split-Path $PSScriptRoot -Parent) rev-parse HEAD",
  'Set-Content -LiteralPath (Join-Path $InstallDir "installed.txt") -Value $commit',
  "exit 0",
  "",
].join("\r\n");

// Stands in for the check of an installed version: records what the launcher passed.
const FAKE_CHECK =
  'import { writeFileSync } from "node:fs";\n' +
  'writeFileSync(new URL("./args.json", import.meta.url), JSON.stringify(process.argv.slice(2)));\n';

const windowsTest = (name, run) => test(name, { skip: WINDOWS ? false : "Windows only" }, run);

function git(cwd, ...args) {
  const run = spawnSync("git", [...GIT_IDENTITY, "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, `git ${args.join(" ")} failed:\n${run.stderr}`);
  return run.stdout.trim();
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function scratch(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function commit(repo, file, text, message) {
  write(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", message);
}

// A server (bare repository), the checkout the updater sees at "a"-"b", and the checkout the
// history is made in. `rewritten`: the server gets "a"-"b again"-"c" instead, pushed with force.
// `behind`: the server gets one more commit, "a"-"b"-"c".
function fixture(t, { rewritten = false, behind = false } = {}) {
  const dir = scratch(t, "self-update-");
  const server = join(dir, "server.git");
  const author = join(dir, "author");
  const checkout = join(dir, "checkout");
  spawnSync("git", ["init", "--bare", "-q", server]);
  git(server, "symbolic-ref", "HEAD", "refs/heads/main");
  spawnSync("git", ["init", "-q", author]);
  git(author, "checkout", "-q", "-B", "main");
  commit(author, "file.txt", "a\n", "a");
  commit(author, "file.txt", "b\n", "b");
  git(author, "remote", "add", "origin", server);
  git(author, "push", "-q", "-u", "origin", "main");
  git(dir, "clone", "-q", server, checkout);
  const former = git(checkout, "rev-parse", "HEAD");
  if (rewritten) {
    git(author, "reset", "-q", "--hard", "HEAD~1");
    commit(author, "file.txt", "b again\n", "b again");
    commit(author, "second.txt", "c\n", "c");
    git(author, "push", "-q", "--force", "origin", "main");
  } else if (behind) {
    commit(author, "file.txt", "c\n", "c");
    git(author, "push", "-q", "origin", "main");
  }
  // The stand-in is not committed: the updater only needs the file, and a reset keeps it.
  write(join(checkout, "scripts", "install.ps1"), FAKE_INSTALLER);
  return { dir, server, checkout, former, installDir: join(dir, "install") };
}

function checkUpdate({ checkout, installDir }, ...flags) {
  return spawnSync(
    process.execPath,
    [join(SCRIPTS, "check-update.mjs"), "--repo", checkout, "--install-dir", installDir, ...flags],
    // no terminal on stdin, as behind `zcode -p`
    { encoding: "utf8", input: "" },
  );
}

function installed({ installDir }) {
  const file = join(installDir, "installed.txt");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

// An installed version as the launcher sees it: a folder whose name ends with the short commit.
function installVersion({ installDir }, commit7) {
  write(
    join(installDir, "versions", `20260101-000000-${commit7}`, "ZCode-CLI-Portable", "zcode.cmd"),
    "",
  );
}

const serverTip = ({ server }) => git(server, "rev-parse", "main");

function backupBranch(checkout) {
  const run = spawnSync("git", ["-C", checkout, "rev-parse", BACKUP_BRANCH], { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : "";
}

windowsTest("the forced check of an up-to-date checkout installs nothing and says so", (t) => {
  const f = fixture(t);
  installVersion(f, f.former.slice(0, 7));
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Новых коммитов на сервере нет: установлена последняя версия/);
  assert.equal(installed(f), "");
});

windowsTest("the forced check finishes an update whose install failed", (t) => {
  const f = fixture(t);
  installVersion(f, "0000000"); // an older build: the checkout already has the commits of the server
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Исходники уже актуальны/);
  assert.equal(installed(f), f.former);
});

windowsTest("the forced check fast-forwards a checkout that only lacks commits", (t) => {
  const f = fixture(t, { behind: true });
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), serverTip(f));
  assert.equal(backupBranch(f.checkout), "");
  assert.equal(installed(f), serverTip(f));
  assert.match(run.stderr, /Обновление установлено\. Запусти zcode ещё раз/);
});

windowsTest(
  "the forced check puts a checkout on the rewritten history and keeps a backup branch",
  (t) => {
    const f = fixture(t, { rewritten: true });
    const run = checkUpdate(f, "--force", "--yes", "--only");
    assert.equal(run.status, 0, run.stderr);
    assert.equal(git(f.checkout, "rev-parse", "HEAD"), serverTip(f));
    assert.equal(backupBranch(f.checkout), f.former);
    assert.equal(installed(f), serverTip(f));
    assert.match(run.stderr, /ветке backup-before-update/);
  },
);

windowsTest("a checkout with uncommitted changes is left alone", (t) => {
  const f = fixture(t, { rewritten: true });
  write(join(f.checkout, "file.txt"), "my edit\n");
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), f.former);
  assert.equal(backupBranch(f.checkout), "");
  assert.equal(installed(f), "");
  assert.match(run.stderr, /незакоммичённые изменения/);
  assert.match(run.stderr, /zcode update/);
});

windowsTest("an untracked file does not stop the move to the rewritten history", (t) => {
  const f = fixture(t, { rewritten: true });
  write(join(f.checkout, "notes.txt"), "kept\n");
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), serverTip(f));
  assert.equal(readFileSync(join(f.checkout, "notes.txt"), "utf8"), "kept\n");
});

windowsTest("a checkout that is only ahead of the server is not moved", (t) => {
  const f = fixture(t);
  commit(f.checkout, "mine.txt", "not pushed\n", "mine"); // commits of its own, as where the development happens
  const local = git(f.checkout, "rev-parse", "HEAD");
  const run = checkUpdate(f, "--force", "--yes", "--only");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /На сервере нет ничего нового: устанавливать нечего\./);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), local);
  assert.equal(backupBranch(f.checkout), "");
  assert.equal(installed(f), "");
});

windowsTest("without a terminal the daily check names the command and changes nothing", (t) => {
  const f = fixture(t, { rewritten: true });
  const run = checkUpdate(f);
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stderr.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /Доступно обновление ZCode CLI: 2 новых коммитов\. Установить: zcode update\./,
  );
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), f.former);
  assert.equal(installed(f), "");
});

// A fake install root for the launcher: the newest version holds the real node (to run the fake
// check), the fake check and the fake CLI.
function launcherRoot(t, checkout) {
  const root = join(scratch(t, "zcode-launcher-"), "ZCodeCLI");
  const version = join(root, "versions", "20260101-000000-abcdef0", "ZCode-CLI-Portable");
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(join(SCRIPTS, "zcode-launcher.cmd"), join(root, "bin", "zcode.cmd"));
  mkdirSync(join(version, "runtime"), { recursive: true });
  mkdirSync(join(version, "agent"), { recursive: true });
  const node = join(version, "runtime", "node.exe");
  try {
    linkSync(process.execPath, node);
  } catch {
    copyFileSync(process.execPath, node); // another volume: a hard link is not possible there
  }
  write(join(version, "agent", "check-update.mjs"), FAKE_CHECK);
  write(join(version, "zcode.cmd"), '@echo off\r\necho %*> "%~dp0cli-args.txt"\r\n');
  write(join(root, "source-repo.txt"), checkout);
  return { root, launcher: join(root, "bin", "zcode.cmd"), version };
}

function runLauncher({ launcher }, ...args) {
  const command = [`"${launcher}"`, ...args].join(" ");
  return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
    encoding: "utf8",
    windowsVerbatimArguments: true,
  });
}

const checkArgs = ({ version }) => {
  const file = join(version, "agent", "args.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
};

const cliArgs = ({ version }) => {
  const file = join(version, "cli-args.txt");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
};

windowsTest("`zcode update` runs the forced check and starts no CLI", (t) => {
  const f = fixture(t);
  const root = launcherRoot(t, f.checkout);
  const run = runLauncher(root, "update");
  assert.equal(run.status, 0, run.stderr);
  // The launcher names the install root as `<its folder>\..`: that is the path it is given.
  assert.deepEqual(checkArgs(root), [
    "--repo",
    f.checkout,
    "--install-dir",
    root.root + "\\bin\\..",
    "--force",
    "--yes",
    "--only",
  ]);
  assert.equal(cliArgs(root), null);
});

windowsTest("an ordinary start runs the daily check and starts the CLI", (t) => {
  const f = fixture(t);
  const root = launcherRoot(t, f.checkout);
  const run = runLauncher(root, "hello");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(checkArgs(root), [
    "--repo",
    f.checkout,
    "--install-dir",
    root.root + "\\bin\\..",
  ]);
  assert.equal(cliArgs(root), "hello");
});

windowsTest("`zcode update` without a source checkout says how to install", (t) => {
  const f = fixture(t);
  const root = launcherRoot(t, f.checkout);
  rmSync(join(root.root, "source-repo.txt"));
  const run = runLauncher(root, "update");
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout + run.stderr,
    /irm https:\/\/raw\.githubusercontent\.com\/lemur-galago\/ZCode\/main\/scripts\/install\.ps1 \| iex/,
  );
  assert.equal(checkArgs(root), null);
});

// The function of the installer by hand: dot-sourcing the script defines it without installing.
function syncCheckout(checkout) {
  const quote = (text) => `'${text.replace(/'/g, "''")}'`;
  return spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `. ${quote(join(SCRIPTS, "install.ps1"))}; Sync-SourceCheckout ${quote(checkout)}`,
    ],
    { encoding: "utf8" },
  );
}

windowsTest("the installer brings an existing checkout to origin/main", (t) => {
  const f = fixture(t, { behind: true });
  const run = syncCheckout(f.checkout);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), serverTip(f));
  assert.equal(backupBranch(f.checkout), "");
  assert.match(run.stdout, /The checkout was updated to origin\/main/);
});

windowsTest(
  "the installer puts a checkout on the rewritten history and keeps a backup branch",
  (t) => {
    const f = fixture(t, { rewritten: true });
    const run = syncCheckout(f.checkout);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(git(f.checkout, "rev-parse", "HEAD"), serverTip(f));
    assert.equal(backupBranch(f.checkout), f.former);
    assert.match(run.stdout, /branch backup-before-update/);
  },
);

windowsTest("the installer leaves a checkout with uncommitted changes alone", (t) => {
  const f = fixture(t, { rewritten: true });
  write(join(f.checkout, "file.txt"), "my edit\n");
  const run = syncCheckout(f.checkout);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(git(f.checkout, "rev-parse", "HEAD"), f.former);
  assert.equal(backupBranch(f.checkout), "");
  assert.equal(readFileSync(join(f.checkout, "file.txt"), "utf8"), "my edit\n");
  assert.match(run.stdout + run.stderr, /has uncommitted changes/);
});
