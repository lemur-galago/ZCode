// Puts the terminal back to normal once the CLI process is gone.
//
// A TUI restores the terminal itself when it exits by itself. When the process is killed or
// crashes instead, nothing does: the shell gets its prompt back in the alternate screen, over
// the last frame of the TUI, and the terminal still reports the mouse to "the program" - so
// every mouse move is typed into the command line. The inner launcher runs this script with
// the exit code of the CLI. The shell wrapper for Git Bash (scripts/zcode) runs it for the
// case that cmd.exe itself is killed, and because its own printf cannot do all of it: Git
// Bash swallows "modifyOtherKeys off" (CSI > 4 m) that one of its programs writes, measured
// 2026-12-13, while a native program gets it through. printf is what is left when no
// installed version has this script.
//
//   node terminal-reset.mjs <exit code> [--print-only] [--terminal]
//
// stdout must be a terminal: a piped `zcode -p` must not get escape codes in its output.
// After a clean exit the sequences change nothing, so they are sent for every exit code: a
// killed process can have exit code 0 too (TerminateProcess takes the code it is given).
// The line of text is printed for the codes a kill or a crash produces; 2 and 3 are the
// CLI's own errors (not signed in, quota), it has said what was wrong itself. Code 1 is
// also what the CLI uses for its own failures, so the line states the code and nothing more.
// --print-only: the command never opens a TUI (-p, --version, ...), nothing to put back.
// --terminal: the caller has looked, stdout is a terminal (from Git Bash a native program
// does not see one in every configuration).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ESC = "\u001b";

// What a TUI turns on, turned off; then the screen and the cursor.
// ?1047l and ?47l leave the alternate screen without touching the cursor: a second ?1049l
// after a clean exit would move the cursor to where an earlier TUI was started.
export const TERMINAL_RESET = [
  `${ESC}[?2026l`, // synchronized output off: the rest must be shown at once
  `${ESC}[?1000l`, // mouse off ...
  `${ESC}[?1002l`, // ... button-event tracking ...
  `${ESC}[?1003l`, // ... any-event tracking ...
  `${ESC}[?1006l`, // ... SGR reports ...
  `${ESC}[?1015l`, // ... urxvt reports
  `${ESC}[?1004l`, // focus reports off
  `${ESC}[?2004l`, // bracketed paste off
  `${ESC}[?2031l`, // styled underline off
  `${ESC}[<u`, // kitty keyboard: pop every stacked mode ...
  `${ESC}[=0;1u`, // ... and set the flags to none ...
  `${ESC}[>4;0m`, // ... and modifyOtherKeys off (the sequence the TUI library sends itself)
  `${ESC}[?1047l`, // alternate screen off ...
  `${ESC}[?47l`, // ... (both spellings)
  `${ESC}[r`, // scroll region: the whole screen
  `${ESC}[?6l`, // origin mode off
  `${ESC}[?7h`, // autowrap on
  `${ESC}[4l`, // insert mode off
  `${ESC}[0m`, // default attributes
  `${ESC}[0 q`, // default cursor shape
  `${ESC}[?25h`, // cursor visible
].join("");

export function isKillOrCrashCode(code) {
  // 1: taskkill /F and an uncaught exception; below 0: Stop-Process and NTSTATUS codes;
  // 128 and above: an aborted process (134 = out of memory).
  return code === 1 || code < 0 || code >= 128;
}

/** What goes to the terminal for one exit code; "" when nothing is to be printed. */
export function terminalResetOutput(code, { printOnly = false, tty = false } = {}) {
  if (printOnly || !tty || !Number.isInteger(code)) return "";
  if (!isKillOrCrashCode(code)) return TERMINAL_RESET;
  return (
    `${TERMINAL_RESET}zcode ended with code ${code}. ` +
    "The terminal is put back to normal. The session is saved: reopen it with zcode --resume\n"
  );
}

function main(argv) {
  const code = Number(argv[0]);
  const printOnly = argv.includes("--print-only");
  const terminal = argv.includes("--terminal");
  const output = terminalResetOutput(code, {
    printOnly,
    tty: terminal || Boolean(process.stdout.isTTY),
  });
  if (output) process.stdout.write(output);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
