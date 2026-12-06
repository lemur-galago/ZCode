// Local patch (terminal-title): the tab of a terminal shows the title a program
// sets (OSC 0), and the tab of the IDE is named after it. The TUI never set
// one, so the tab kept the title of the shell ("Windows PowerShell 5.1")
// however the session was named. The tab shows the title of the session now,
// as Kimi CLI does, and the name of the product until there is one. Nothing is
// restored on exit: the title the shell had is not known to the program.

import type { TuiSetTerminalTitle } from "./types.js";

export const TERMINAL_TITLE_FALLBACK = "ZCode";

/** A tab is narrow; the rest of a longer title would only be cut by the terminal. */
export const TERMINAL_TITLE_MAX_LENGTH = 80;

const ESCAPE = "\u001b";
const BEL = "\u0007";

/** Control characters, C0 and C1, are not text of a title; an escape sequence of a title must not reach the terminal as one. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * The title as a terminal takes it: one line of plain characters, no longer
 * than a tab shows. A title without text gives the name of the product.
 */
export function terminalTitleLabel(title: string | undefined): string {
  const flat = (title ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (flat.length === 0) return TERMINAL_TITLE_FALLBACK;
  const points = Array.from(flat);
  if (points.length <= TERMINAL_TITLE_MAX_LENGTH) return flat;
  return `${points.slice(0, TERMINAL_TITLE_MAX_LENGTH - 1).join("")}…`;
}

/** OSC 0 names the window and its icon; BEL closes the sequence. */
export function terminalTitleSequence(label: string): string {
  return `${ESCAPE}]0;${label}${BEL}`;
}

/**
 * Writes titles to the stream the renderer draws on. The title is written as
 * its own piece, so it never lands inside a frame of the renderer. A stream
 * which refuses it is not worth the interface: the write is dropped.
 */
export function createTerminalTitleWriter(stdout: {
  write: (chunk: string) => boolean;
}): TuiSetTerminalTitle {
  return (title) => {
    try {
      stdout.write(terminalTitleSequence(terminalTitleLabel(title)));
    } catch {
      // Nothing else can be done about a title.
    }
  };
}
