#!/usr/bin/env node
// Once-per-day self-update check for the fork source checkout.
// Usage:
//   node check-update.mjs --repo <path-to-source-repo> --install-dir <zcode-install-root> [--git <git.exe>] [--yes] [--force] [--only]
// Behavior:
//   - skipped when .update-check-stamp in the install root is younger than 24 hours (--force overrides)
//   - first asks only whether the tip of origin/main has moved (10 seconds): nothing is downloaded
//     while there is nothing new, and a network that does not answer is recognized quickly
//   - a failed attempt (offline) is not tried again for an hour and never blocks launching
//   - when the tip has moved: fetches the new commits (they can be tens of megabytes and a killed
//     fetch keeps nothing, so this step may take minutes), shows them and asks "Установить сейчас? [y/N]";
//     without a terminal on stdin nothing is asked, one line goes to stderr instead
//   - on accept: the checkout is brought to origin/main, then scripts/install.ps1 from the source repo runs.
//     A checkout with commits of its own (the history of the server was rewritten) is put on the
//     history of the server, its former state stays in the branch backup-before-update; a checkout
//     with uncommitted changes to tracked files is left alone
//   - --force --yes --only is `zcode update` of the launcher: at once and without a question, and
//     no CLI is started after it. --force alone also makes every silent exit say why
//   - every message goes to stderr: stdout belongs to the CLI (`zcode -p`)
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const readArg = (name, fallback = "") => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const REPO = resolve(readArg("--repo"));
const INSTALL_DIR = resolve(readArg("--install-dir"));
const FLAG_YES = args.includes("--yes");
const FLAG_FORCE = args.includes("--force");
// Local patch (zcode-update-command): the launcher starts no CLI after this run (`zcode update`).
const FLAG_ONLY = args.includes("--only");
const STAMP = resolve(INSTALL_DIR, ".update-check-stamp");
const FAILED_STAMP = resolve(INSTALL_DIR, ".update-check-stamp-failed");
// Local patch (zcode-update-command): the branch that keeps the former state of a checkout
// reachable once the checkout is put on the history of the server.
const BACKUP_BRANCH = "backup-before-update";
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000; // after a failed attempt: offline must not mean waiting on every launch
const TIP_TIMEOUT_MS = 10000;
// The fetch and the pull download the update: it can be tens of megabytes (the v4.0.0 merge: 15 MB),
// and a killed fetch keeps nothing. The build that follows needs far more from the network anyway.
const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const PULL_TIMEOUT_MS = 10 * 60 * 1000;
const SLOW_FETCH_NOTICE_MS = 3000; // in a terminal: say what the start is waiting for

// git: explicit --git > system git (the one that made the clone) > MinGit bundled with the install.
// Resolved on first use.
let git;
function resolveGit() {
  const explicit = readArg("--git");
  if (explicit) return explicit;
  if (!spawnSync("git", ["--version"], { stdio: "ignore" }).error) return "git";
  // one level above agent\: <ZCode-CLI-Portable>\git\cmd\git.exe
  const portable = resolve(dirname(fileURLToPath(import.meta.url)), "..", "git", "cmd", "git.exe");
  return existsSync(portable) ? portable : "git";
}

function gitRun(gitArgs) {
  git ??= resolveGit();
  return spawnSync(git, ["-C", REPO, ...gitArgs], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// Like gitRun, but gives up after timeoutMs. git is then killed together with its helper
// processes (git-remote-https and the like): killed alone, it leaves them waiting on the network.
function gitRunWithTimeout(gitArgs, timeoutMs) {
  return new Promise((resolvePromise) => {
    git ??= resolveGit();
    const child = spawn(git, ["-C", REPO, ...gitArgs], { stdio: ["ignore", "pipe", "pipe"] });
    const result = { status: null, stdout: "", stderr: "", timedOut: false };
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (result.stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => (result.stderr += chunk));
    let killed = false;
    const timer = setTimeout(() => {
      result.timedOut = true;
      killed = true;
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    }, timeoutMs);
    const done = (status) => {
      clearTimeout(timer);
      result.status = status;
      resolvePromise(result);
    };
    child.on("error", (error) => {
      clearTimeout(timer);
      result.error = error;
      resolvePromise(result);
    });
    // A grandchild that the kill did not reach can keep the pipes open (seen with a hook's child):
    // after the kill the wait ends with git itself, not with its output.
    child.on("exit", (status) => {
      if (killed) done(status);
    });
    child.on("close", (status) => {
      if (!killed) done(status);
    });
  });
}

// Why a git command did not finish, for the diagnostic of --force.
function failureReason(result, timeoutMs) {
  if (result.timedOut) return `no answer in ${timeoutMs / 1000} s`;
  return result.error?.code ?? `exit code ${result.status ?? "none"}`;
}

// The last line of what a git command said: the one that names the reason.
function lastLine(text) {
  return text?.trim().split("\n").at(-1)?.trim() ?? "";
}

function writeStamp(file) {
  try {
    writeFileSync(file, String(Date.now()));
  } catch {
    // best effort only
  }
}

async function isFresh(file, maxAgeMs) {
  try {
    const s = await stat(file);
    return Date.now() - s.mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

// Resolves with the trimmed answer, or with "" when stdin closes before there is one.
function ask(question) {
  return new Promise((resolvePromise) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    let settled = false;
    const answer = (value) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolvePromise(value.trim().toLowerCase());
    };
    rl.on("close", () => answer(""));
    rl.question(question, answer);
  });
}

const say = (text = "") => console.error(text);

// Local patch (zcode-update-command). Whether a tracked file of the checkout has uncommitted
// changes. Untracked files are not counted: a reset leaves them as they are.
function hasLocalChanges() {
  return Boolean(gitRun(["status", "--porcelain", "--untracked-files=no"]).stdout?.trim());
}

// The short commit the newest installed version was built from: the last part of the folder
// name of that version (the launcher starts the same folder). Empty when nothing is installed.
function installedCommit() {
  try {
    const versions = resolve(INSTALL_DIR, "versions");
    const newest = readdirSync(versions)
      .filter((name) => existsSync(resolve(versions, name, "ZCode-CLI-Portable", "zcode.cmd")))
      .sort()
      .at(-1);
    return newest?.slice(newest.lastIndexOf("-") + 1) ?? "";
  } catch {
    return "";
  }
}

function runInstaller() {
  return spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve(REPO, "scripts/install.ps1"),
      "-InstallDir",
      INSTALL_DIR,
    ],
    { stdio: "inherit" },
  );
}

function reportInstall(install) {
  if (install.status === 0) {
    say(
      FLAG_ONLY
        ? "Обновление установлено. Запусти zcode ещё раз, чтобы работать на новой версии."
        : "Обновление установлено. Запускаю новую версию...",
    );
  } else {
    say(
      "Установка не удалась (код " +
        install.status +
        "). Проверь вывод выше; повторить: zcode update.",
    );
  }
}

// The ordinary update: the checkout only lacks commits of the server.
async function fastForward() {
  const pull = await gitRunWithTimeout(["pull", "--ff-only", "origin", "main"], PULL_TIMEOUT_MS);
  if (pull.status === 0) return "";
  const reason = pull.timedOut
    ? `no answer in ${PULL_TIMEOUT_MS / 60000} minutes`
    : lastLine(pull.stderr);
  return `git pull${reason ? `: ${reason}` : ""}`;
}

// Local patch (zcode-update-command). The checkout has commits of its own and lacks commits of
// the server: the fork puts its commits under every new upstream release again and pushes with
// force, so every other checkout keeps the former history, and a pull cannot fast-forward over
// that. The checkout is put on the history of the server as a whole; the branch keeps its former
// state reachable. Resolves with "" when it is done, else with the reason.
function moveToOrigin(origin, head) {
  if (hasLocalChanges()) return "в клоне появились незакоммичённые изменения";
  const backup = gitRun(["branch", "-f", BACKUP_BRANCH, head]);
  if (backup.status !== 0)
    return `git branch${lastLine(backup.stderr) ? `: ${lastLine(backup.stderr)}` : ""}`;
  const reset = gitRun(["reset", "--hard", origin]);
  if (reset.status !== 0)
    return `git reset${lastLine(reset.stderr) ? `: ${lastLine(reset.stderr)}` : ""}`;
  say(`Клон переставлен на историю сервера, его прежнее состояние - в ветке ${BACKUP_BRANCH}.`);
  return "";
}

if (!readArg("--repo") || !readArg("--install-dir")) {
  say("check-update: --repo and --install-dir are required");
  process.exit(0); // never block the launcher on argument errors
}

if ((await isFresh(STAMP, DAY_MS)) && !FLAG_FORCE) process.exit(0);
if ((await isFresh(FAILED_STAMP, RETRY_MS)) && !FLAG_FORCE) process.exit(0);

// Only the tip of origin/main is asked for first: that is fast even when the update is big, and
// a network that does not answer is recognized in the same 10 seconds as before.
const tip = await gitRunWithTimeout(
  ["ls-remote", "--exit-code", "origin", "refs/heads/main"],
  TIP_TIMEOUT_MS,
);
const remoteHead = tip.stdout
  .split("\n")
  .find((line) => line.trim().endsWith("\trefs/heads/main"))
  ?.split("\t")[0]
  .trim();
if (!remoteHead) {
  // Offline, no remote or no git: stay quiet. The stamp skips the wait on the launches of the next hour.
  writeStamp(FAILED_STAMP);
  if (FLAG_FORCE) {
    // Local patch (zcode-update-command): `zcode update` is started by hand, so it says what went wrong.
    say(
      tip.status === 0
        ? "Проверить обновление не удалось: на сервере нет ветки main."
        : `Проверить обновление не удалось (git ls-remote: ${failureReason(tip, TIP_TIMEOUT_MS)}). Проверь сеть и попробуй ещё раз.`,
    );
  }
  process.exit(0);
}

const head = gitRun(["rev-parse", "HEAD"]).stdout?.trim();
if (!head || head === remoteHead) {
  writeStamp(STAMP);
  // Local patch (zcode-update-command): the daily check stays silent here. `zcode update` says
  // that there is nothing new, and it finishes an update whose install failed: the checkout
  // already has the commits, the installed version is still the former one.
  const installed = installedCommit();
  if (FLAG_FORCE && head && installed && !head.startsWith(installed)) {
    say(
      `Исходники уже актуальны (${head.slice(0, 7)}), установлена версия ${installed}: собираю и устанавливаю (несколько минут)...`,
    );
    reportInstall(runInstaller());
  } else if (FLAG_FORCE) {
    say(
      `Новых коммитов на сервере нет: установлена последняя версия (${installed || head?.slice(0, 7) || "?"}).`,
    );
  }
  process.exit(0);
}

// origin/main has moved: the new commits are needed for the list. That is the download.
const notice = process.stdin.isTTY
  ? setTimeout(() => say("Скачиваю обновление исходников..."), SLOW_FETCH_NOTICE_MS)
  : undefined;
const fetch = await gitRunWithTimeout(["fetch", "origin", "main"], FETCH_TIMEOUT_MS);
clearTimeout(notice);
if (fetch.status !== 0) {
  if (fetch.timedOut) {
    // The link is too slow for this update. Asked again tomorrow: the wait must not come back every hour.
    writeStamp(STAMP);
    say(
      `Обновление есть, но скачать его за ${FETCH_TIMEOUT_MS / 60000} минут не удалось (медленная сеть). Попробую завтра.`,
    );
  } else {
    // Offline, no remote or no git: stay quiet. The stamp skips the wait on the launches of the next hour.
    writeStamp(FAILED_STAMP);
    // Local patch (zcode-update-command): `zcode update` is started by hand, so it says what went wrong.
    if (FLAG_FORCE) {
      say(
        `Скачать обновление не удалось (git fetch: ${failureReason(fetch, FETCH_TIMEOUT_MS)}). Проверь сеть и попробуй ещё раз.`,
      );
    }
  }
  process.exit(0);
}

const origin = gitRun(["rev-parse", "origin/main"]).stdout?.trim();
if (!origin || head === origin) {
  writeStamp(STAMP);
  process.exit(0);
}

const count = gitRun(["rev-list", "--count", `${head}..${origin}`]).stdout?.trim() ?? "?";
if (count === "0") {
  // The checkout has commits of its own and lacks none of origin/main: nothing to install.
  writeStamp(STAMP);
  if (FLAG_FORCE) say("На сервере нет ничего нового: устанавливать нечего.");
  process.exit(0);
}
// Local patch (zcode-update-command): commits of the checkout that the server lacks. Then a pull
// cannot fast-forward, and the checkout has to be put on the history of the server instead.
const own = Number(gitRun(["rev-list", "--count", `${origin}..${head}`]).stdout?.trim()) || 0;
const log =
  gitRun(["log", "--oneline", "--max-count=5", `${head}..${origin}`]).stdout?.trim() ?? "";

// Nobody can answer here (zcode -p, app-server, closed stdin): one line instead of a question.
if (!FLAG_YES && !process.stdin.isTTY) {
  say(`Доступно обновление ZCode CLI: ${count} новых коммитов. Установить: zcode update.`);
  writeStamp(STAMP);
  process.exit(0);
}

// A checkout with uncommitted changes is never moved: the move would rewrite its working tree.
if (own > 0 && hasLocalChanges()) {
  say(
    `Доступно обновление ZCode CLI: ${count} новых коммитов, но в клоне исходников есть коммиты, которых нет на сервере (${own}).`,
  );
  say(
    `Переставить клон на историю сервера нельзя: в нём есть незакоммичённые изменения (${REPO}).`,
  );
  say("Сначала закоммить или отмени их, потом запусти zcode update.");
  writeStamp(STAMP);
  process.exit(0);
}

say("");
say(`=== Доступно обновление ZCode CLI: ${count} новых коммитов ===`);
for (const line of log.split("\n")) if (line) say("  " + line);
if (count === "?" || Number(count) > 5) say("  ...");
if (own > 0) {
  say(
    `В клоне есть коммиты, которых нет на сервере (${own}): так бывает, когда историю на сервере переписали.`,
  );
  say(
    `Установка переставит клон на историю сервера; его прежнее состояние останется в ветке ${BACKUP_BRANCH}.`,
  );
}

let accept = FLAG_YES;
if (!accept) {
  const answer = await ask("Установить сейчас? [y/N] ");
  accept = answer === "y" || answer === "д" || answer === "yes";
}

if (accept) {
  const failed = own > 0 ? moveToOrigin(origin, head) : await fastForward();
  if (failed) {
    say(
      `Не удалось обновить исходники (${failed}). Установку пропущено, попробуй позже: zcode update.`,
    );
  } else {
    say("Исходники обновлены, собираю и устанавливаю (несколько минут)...");
    reportInstall(runInstaller());
  }
} else {
  say("Хорошо, обновление отложено (спрошу не раньше чем через сутки).");
}
writeStamp(STAMP);
process.exit(0);
