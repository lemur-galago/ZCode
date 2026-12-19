// Local patch (terminal-title): the tab of a terminal shows the title a program
// sets (OSC 0), and the tab of the IDE is named after it. The TUI never set
// one, so the tab kept the title of the shell ("Windows PowerShell 5.1")
// however the session was named. The tab shows the title of the session now,
// as Kimi CLI does, and the name of the product until there is one. Nothing is
// restored on exit: the title the shell had is not known to the program.
//
// Local patch (child-session-attention): the tab also says that the session
// waits for the user - a question, an approval. A session that waits is found
// among the tabs of the terminal without opening each of them. The marks stand
// before the title, where the cut of a long title does not reach them.

import type { TuiSetTerminalTitle } from "./types.js";

export const TERMINAL_TITLE_FALLBACK = "ZCode";

/** A tab is narrow; the rest of a longer title would only be cut by the terminal. */
export const TERMINAL_TITLE_MAX_LENGTH = 80;

const ESCAPE = "\u001b";
const BEL = "\u0007";

/** What the requests waiting in the panel are: a question is answered, the rest approved. */
export type AttentionCounts = { approvals: number; questions: number };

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

/** The requests of the queue by what they wait for. */
export function attentionCounts(
  queue: ReadonlyArray<{ questionState?: unknown }>,
): AttentionCounts {
  const counts: AttentionCounts = { approvals: 0, questions: 0 };
  for (const item of queue) {
    if (item.questionState) counts.questions += 1;
    else counts.approvals += 1;
  }
  return counts;
}

/**
 * `[?] 1 [!] 2`: a question under the sign of a question, an approval under
 * the sign of a warning; a kind that waits for nothing is left out.
 */
export function attentionMarks(counts: AttentionCounts): string | undefined {
  const marks = [
    ...(counts.questions > 0 ? [`[?] ${counts.questions}`] : []),
    ...(counts.approvals > 0 ? [`[!] ${counts.approvals}`] : []),
  ];
  return marks.length > 0 ? marks.join(" ") : undefined;
}

/** The title as the tab shows it while the session waits: the marks, a dot, the title. */
export function terminalTitleWithAttention(
  title: string | undefined,
  counts: AttentionCounts,
): string | undefined {
  const marks = attentionMarks(counts);
  return marks ? `${marks} · ${terminalTitleLabel(title)}` : title;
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
