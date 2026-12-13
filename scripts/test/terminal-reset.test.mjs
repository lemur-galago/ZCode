// scripts/terminal-reset.mjs: what goes to the terminal after the CLI process is gone, and
// that the two launchers that use it agree with it (the inner launcher is written by
// assemble-portable.mjs, the shell wrapper is scripts/zcode).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { isKillOrCrashCode, TERMINAL_RESET, terminalResetOutput } from "../terminal-reset.mjs";

const SCRIPTS = resolve(import.meta.dirname, "..");
const helper = join(SCRIPTS, "terminal-reset.mjs");
const ESC = "\u001b";
const line = (code) =>
  `zcode ended with code ${code}. The terminal is put back to normal. ` +
  "The session is saved: reopen it with zcode --resume\n";

function run(args) {
  const result = spawnSync(process.execPath, [helper, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  assert.equal(result.error, undefined);
  return result;
}

test("the reset turns off every mode a TUI turns on and leaves the alternate screen", () => {
  // Synchronized output first: what follows must not wait for the frame the killed TUI never ended.
  assert.ok(TERMINAL_RESET.startsWith(`${ESC}[?2026l`));
  for (const sequence of [
    "[?1000l",
    "[?1002l",
    "[?1003l",
    "[?1006l",
    "[?1004l",
    "[?2004l",
    "[>4;0m",
    "[?1047l",
    "[?47l",
    "[0m",
    "[?25h",
  ]) {
    assert.ok(TERMINAL_RESET.includes(ESC + sequence), `missing ${JSON.stringify(sequence)}`);
  }
  // The alternate screen is left without restoring a saved cursor: after a clean exit a second
  // ?1049l would move the cursor to where an earlier TUI was started.
  assert.ok(!TERMINAL_RESET.includes("1049"));
  assert.ok(!TERMINAL_RESET.includes(`${ESC}[?1047h`) && !TERMINAL_RESET.includes(`${ESC}[?47h`));
  for (const character of TERMINAL_RESET) {
    assert.ok(character === ESC || (character >= "\u0020" && character <= "\u007e"));
  }
});

test("the codes of a kill or a crash", () => {
  for (const code of [1, -1, -1073741819, 128, 134]) assert.equal(isKillOrCrashCode(code), true);
  for (const code of [0, 2, 3, 5, 7, 13, 127]) assert.equal(isKillOrCrashCode(code), false);
});

test("nothing without a terminal, for a command that never opens a TUI, or without a code", () => {
  for (const code of [0, 1, 2, -1, 134]) {
    assert.equal(terminalResetOutput(code, { tty: false }), "");
    assert.equal(terminalResetOutput(code, { tty: true, printOnly: true }), "");
  }
  assert.equal(terminalResetOutput(1, { tty: true }), TERMINAL_RESET + line(1));
  assert.equal(terminalResetOutput(1), "");
  assert.equal(terminalResetOutput(1, { tty: true, printOnly: false }), TERMINAL_RESET + line(1));
  for (const code of [Number.NaN, 1.5, "1", undefined]) {
    assert.equal(terminalResetOutput(code, { tty: true }), "");
  }
});

test("every exit code resets the terminal; only a kill or a crash adds a line", () => {
  // A killed process can have exit code 0: TerminateProcess takes the code it is given.
  for (const code of [0, 2, 3, 7])
    assert.equal(terminalResetOutput(code, { tty: true }), TERMINAL_RESET);
  for (const code of [1, -1, -1073741819, 134]) {
    assert.equal(terminalResetOutput(code, { tty: true }), TERMINAL_RESET + line(code));
  }
});

test("the script itself prints nothing when stdout is a pipe", () => {
  for (const args of [["0"], ["1"], ["-1"], ["2"], ["1", "--print-only"], [], ["abc"]]) {
    const result = run(args);
    assert.equal(result.status, 0, `exit code of ${args.join(" ")}`);
    assert.equal(result.stdout, "", `stdout of ${args.join(" ")}`);
    assert.equal(result.stderr, "", `stderr of ${args.join(" ")}`);
  }
});

test("--terminal: the caller has seen that stdout is a terminal", () => {
  // The shell wrapper for Git Bash looks itself; what it prints must not depend on whether
  // the native program sees the terminal.
  for (const code of [0, 2, 7]) {
    const result = run([String(code), "--terminal"]);
    assert.equal(result.status, 0, `exit code for ${code}`);
    assert.equal(result.stdout, TERMINAL_RESET, `stdout for ${code}`);
    assert.equal(result.stderr, "", `stderr for ${code}`);
  }
  const killed = run(["1", "--terminal"]);
  assert.equal(killed.stdout, TERMINAL_RESET + line(1));
  // A command that never opens a TUI has nothing to put back, whatever the terminal is.
  assert.equal(run(["1", "--terminal", "--print-only"]).stdout, "");
});

test("the shell wrapper scripts/zcode asks the helper first and prints the same as a fallback", () => {
  const wrapper = readFileSync(join(SCRIPTS, "zcode"), "utf8");
  // The helper of the newest version, told that stdout is a terminal: its output reaches the
  // terminal whole, the printf below does not (the head of terminal-reset.mjs says why).
  assert.match(wrapper, /^here=\$\(dirname "\$0"\)\r?$/m);
  assert.match(wrapper, /^ZCODE_SHELL_WRAPPER=1 "\$here\/zcode\.cmd" "\$@"\r?$/m);
  assert.match(wrapper, /^  for d in "\$here"\/\.\.\/versions\/\*\/ZCode-CLI-Portable; do\r?$/m);
  assert.match(
    wrapper,
    /^    if \[ -f "\$d\/agent\/terminal-reset\.mjs" \]; then latest=\$d; fi\r?$/m,
  );
  assert.match(
    wrapper,
    /^ {2}if \[ -z "\$latest" \] \|\| ! "\$latest\/runtime\/node\.exe" "\$latest\/agent\/terminal-reset\.mjs" "\$status" --terminal; then\r?$/m,
  );
  // What is printed when no version has the helper: the same sequences and the same line.
  const sequences = /^    printf '([^']+)'\r?$/m.exec(wrapper);
  assert.notEqual(sequences, null, "the wrapper has one printf with the sequences");
  assert.equal(sequences[1].replaceAll("\\033", ESC), TERMINAL_RESET);
  const message = /^      printf '([^']+)' "\$status"\r?$/m.exec(wrapper);
  assert.notEqual(message, null, "the wrapper has one printf with the line of text");
  assert.equal(message[1].replace("%s", "1").replaceAll("\\n", "\n"), line(1));
  assert.match(wrapper, /^if \[ -t 1 \]; then\r?$/m);
  assert.doesNotMatch(wrapper, /^exec /m);
});

test("bin\\zcode.cmd marks the commands that never open a TUI for the inner launcher", () => {
  const launcher = readFileSync(join(SCRIPTS, "zcode-launcher.cmd"), "utf8");
  assert.match(launcher, /^if defined SKIP set "ZCODE_PRINT_ONLY=1"\r?$/m);
  const flags = /^set "FLAGS=([^"]+)"/m.exec(launcher)[1].split(" ");
  assert.ok(flags.includes("-p") && flags.includes("--version") && flags.includes("app-server"));
});
