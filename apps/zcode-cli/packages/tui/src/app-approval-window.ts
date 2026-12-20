// Local patch (approval-window): a long request made the panel of the approval taller than
// the terminal. A script of thirty lines, or a question with four wrapped options, pushed
// the decisions and the hint under them below the edge of the screen, and there was no
// way to see what was selected or what the rest of the request said.
//
// The panel is no taller than the terminal now. The request is a window: the lines that
// do not fit wait above and below it, and the decisions and the hint stay in place under
// it. PgUp and PgDn move the window by its own height, Ctrl+Home and Ctrl+End take it to
// the start and the end of the request, as they do for the transcript. A question keeps
// the selected option in its window by itself.
//
// The lines are cut here and not by the renderer: the renderer clips nothing to a box,
// so a row that is taller than the window has to arrive cut. A line is drawn with the
// wrapping of the renderer as every other row is; it is already no longer than the row,
// so the two agree.

import { APP_MAIN_VERTICAL_PADDING_ROWS } from "./app-components.js";
import {
  TRANSCRIPT_MARGIN_BOTTOM,
  TRANSCRIPT_MIN_HEIGHT,
} from "./app-transcript-components.js";
import { displayWidth, wordWrappedLineCount } from "./app-terminal-width.js";
// Local patch (approval-scrollbar): the thumb of the window is drawn like the thumb of the sidebar.
import { sidebarThumbGeometry, type ThumbGeometry } from "./app-sidebar-scrollbar.js";

/** Border and padding, top and bottom. The panel is this tall plus its rows. */
export const PANEL_CHROME_ROWS = 4;
const PANEL_MARGIN_ROWS = 1;
const INTER_WORD_SPACE_WIDTH = 1;
const TAB_STOP_CELLS = 8;
const LINE_BREAK_PATTERN = /\r?\n/u;
const WHITESPACE_PATTERN = /\s+/u;
// The keys that move the window of the body; plain Home and End stay with the composer.
const SCROLL_KEYS = new Set(["pageup", "pagedown", "home", "end"]);

export type WindowRow = { fg: string; key: string; text: string };

/** A piece of a row of the body as the window shows it: whole lines, one row or less. */
export type WindowPiece = { fg: string; height: number; key: string; text: string };

/**
 * The window of the body as it was drawn last. The panel writes it on the prompt at
 * every render and the keys read it: it is a memory of the layout, not state, and
 * nothing redraws for its sake.
 */
export type BodyWindow = {
  /** The first line of the body in the window, from 0. */
  offset: number;
  /** The lines of the body the window holds. */
  rows: number;
  /** The lines of the whole body. */
  total: number;
  /** Where a row of the body lies, in lines: its first line and the line after its last. */
  anchors: ReadonlyMap<string, readonly [number, number]>;
};

export type PanelWindowInput = {
  /** The rows that scroll: the request, the question, the options. */
  body: WindowRow[];
  /** The rows that stay under the body whatever the window shows: the decisions, the hint. */
  pinned: WindowRow[];
  contentWidth: number;
  /**
   * The rows the whole panel may take, its frame included. Undefined leaves the panel as
   * tall as its rows.
   */
  maxRows?: number;
  /** The first line asked for. The window moves it to what the body allows. */
  offset?: number;
  /** The key of the row that has to be in the window. */
  keep?: string;
  /** True when the window shows the end of the body, as a field shows its cursor. */
  tail?: boolean;
};

export type PanelWindow = {
  /** What to draw in place of the rows of the body. */
  pieces: WindowPiece[];
  /** The window, when it holds less than the body; undefined when the body fits or has no cap. */
  window?: BodyWindow;
  /** The rows of the whole panel. */
  height: number;
};

/**
 * The rows the panel may take: the terminal less its padding, a transcript of its
 * minimum height, and the margins of the two. A terminal of a height that is not a
 * number leaves the panel uncapped.
 */
export function approvalPanelMaxRows(terminalHeight: number | undefined): number | undefined {
  if (terminalHeight === undefined || !Number.isFinite(terminalHeight)) return undefined;
  return (
    Math.floor(terminalHeight) -
    APP_MAIN_VERTICAL_PADDING_ROWS -
    TRANSCRIPT_MIN_HEIGHT -
    TRANSCRIPT_MARGIN_BOTTOM -
    PANEL_MARGIN_ROWS
  );
}

/** The lines a text takes in a row of the given width: the indentation kept, tabs as spaces. */
export function wordWrappedLines(value: string, maxCells: number): string[] {
  const limit = Math.max(1, Math.floor(maxCells));
  const lines: string[] = [];
  for (const paragraph of expandTabs(value).split(LINE_BREAK_PATTERN)) {
    // The indentation of a line is kept: a script without it says something else.
    const trimmed = paragraph.replace(/^\s+/u, "");
    const words = trimmed.split(WHITESPACE_PATTERN).filter(Boolean);
    if (words.length > 0) words[0] = paragraph.slice(0, paragraph.length - trimmed.length) + words[0];
    let line = "";
    let width = 0;
    for (const word of words) {
      if (!word) continue;
      splitByCells(word, limit).forEach((piece) => {
        const pieceWidth = displayWidth(piece);
        if (width > 0 && width + INTER_WORD_SPACE_WIDTH + pieceWidth > limit) {
          lines.push(line);
          line = "";
          width = 0;
        }
        if (width > 0) {
          line += " ";
          width += INTER_WORD_SPACE_WIDTH;
        }
        line += piece;
        width += pieceWidth;
      });
    }
    lines.push(line);
  }
  return lines;
}

/** The window of the body, or the whole body when it fits. */
export function fitBodyWindow(input: PanelWindowInput): PanelWindow {
  const lines: WindowRow[] = [];
  const anchors = new Map<string, readonly [number, number]>();
  for (const row of input.body) {
    const start = lines.length;
    for (const text of wordWrappedLines(row.text, input.contentWidth))
      lines.push({ fg: row.fg, key: row.key, text });
    anchors.set(row.key, [start, lines.length]);
  }
  const pinnedHeight = input.pinned.reduce(
    (sum, row) => sum + wordWrappedLineCount(row.text, input.contentWidth),
    0,
  );
  // The rows as the renderer wraps them: a body that fits is drawn as it always was.
  const pieces: WindowPiece[] = input.body.map((row) => ({
    fg: row.fg,
    height: wordWrappedLineCount(row.text, input.contentWidth),
    key: row.key,
    text: row.text,
  }));
  const whole = (): PanelWindow => ({
    pieces,
    height: PANEL_CHROME_ROWS + pieces.reduce((sum, piece) => sum + piece.height, 0) + pinnedHeight,
  });

  // The frame, the rows under the body, a line over the window and a window of the body.
  // A terminal with less room than that gets the whole panel, cut by its edge as it was.
  const room =
    input.maxRows === undefined || !Number.isFinite(input.maxRows)
      ? undefined
      : Math.floor(input.maxRows) - PANEL_CHROME_ROWS - pinnedHeight;
  if (room === undefined || room < MIN_WINDOW_ROWS + 1 || lines.length <= room) return whole();
  const bodyRows = room - 1;

  // One line over the window says what is outside it.
  const offset = windowOffset(lines.length, bodyRows, input, anchors);
  return {
    pieces: piecesOf(lines, offset, bodyRows),
    window: { anchors, offset, rows: bodyRows, total: lines.length },
    height: PANEL_CHROME_ROWS + bodyRows + 1 + pinnedHeight,
  };
}

const MIN_WINDOW_ROWS = 2;

function windowOffset(
  total: number,
  rows: number,
  input: PanelWindowInput,
  anchors: ReadonlyMap<string, readonly [number, number]>,
): number {
  const last = total - rows;
  if (input.tail) return last;
  let offset = Math.min(Math.max(0, Math.floor(input.offset ?? 0)), last);
  const anchor = input.keep ? anchors.get(input.keep) : undefined;
  if (!anchor) return offset;
  if (anchor[0] < offset) return anchor[0];
  if (anchor[1] > offset + rows) return Math.max(0, anchor[1] - rows);
  return offset;
}

function piecesOf(lines: WindowRow[], offset: number, rows: number): WindowPiece[] {
  const pieces: WindowPiece[] = [];
  for (const line of lines.slice(offset, offset + rows)) {
    const previous = pieces.at(-1);
    if (previous && previous.key === line.key && previous.fg === line.fg) {
      previous.text += `\n${line.text}`;
      previous.height += 1;
    } else {
      pieces.push({ fg: line.fg, height: 1, key: line.key, text: line.text });
    }
  }
  return pieces;
}

/** The position of the window in the title of the panel: the lines it shows of the body. */
export function windowPositionLabel(window: BodyWindow): string {
  return `Lines ${window.offset + 1}-${Math.min(window.total, window.offset + window.rows)} of ${
    window.total
  }`;
}

/** What is outside the window, in lines; an empty part is left out. */
export function windowOutsideLabel(window: BodyWindow): string {
  const above = window.offset;
  const below = window.total - window.offset - window.rows;
  const count = (lines: number) => `${lines} more line${lines === 1 ? "" : "s"}`;
  if (above > 0 && below > 0) return `(${count(above)} above, ${below} below)`;
  if (above > 0) return `(${count(above)} above)`;
  if (below > 0) return `(${count(below)} below)`;
  return "";
}

// Local patch (approval-scrollbar): the scrollbar of the body. The window was moved by the keys
// alone, and a line of text under the options was all that said where in the body it was. A
// column one cell wide lies in the right padding of the panel now, as tall as the rows of the
// window, and draws the thumb the way the sidebar does. The lines of the body are its content,
// the rows of the window its viewport.

/** The id of the column of the scrollbar of the body. */
export const WINDOW_SCROLLBAR_ID = "approval-scrollbar";
/** The padding of the panel, in rows: the column of the scrollbar lies in it, over no text. */
export const PANEL_PADDING_ROWS = 1;
/** The lines a turn of the wheel over the panel moves the window. */
export const WHEEL_LINES = 3;

/**
 * The rows between the inner edge of the top border of the panel and its window: the padding,
 * and the line over the window when the panel draws one (a request does, a question does not).
 */
export function approvalScrollbarTop(lineOverTheWindow: boolean): number {
  return PANEL_PADDING_ROWS + (lineOverTheWindow ? 1 : 0);
}

/**
 * The thumb of the scrollbar of the body, in whole rows of the window: its length is the share
 * of the window in the body, it travels from the first line to the last. Null when there is
 * nothing to scroll.
 */
export function windowThumbGeometry(window: BodyWindow): ThumbGeometry | null {
  return sidebarThumbGeometry(
    { content: window.total, scrollTop: window.offset, viewport: window.rows },
    window.rows,
  );
}

/**
 * The first line of the window after a turn of the wheel, or undefined when the wheel does not
 * turn it: a body that fits, a turn along the other axis, or the window already at that end.
 */
export function wheeledWindowOffset(
  window: BodyWindow | undefined,
  direction: string | undefined,
  lines: number = WHEEL_LINES,
): number | undefined {
  if (!window) return undefined;
  const last = window.total - window.rows;
  if (direction === "up") return window.offset > 0 ? Math.max(0, window.offset - lines) : undefined;
  if (direction === "down") {
    return window.offset < last ? Math.min(last, window.offset + lines) : undefined;
  }
  return undefined;
}

/**
 * The offset a key of scrolling asks for, or undefined when the key is not one or the
 * body has nothing outside the window. A place where PgUp means something else, as in
 * the review of the answers, leaves it to that.
 */
export function scrolledOffset(
  key: { name: string; ctrl?: boolean },
  window: BodyWindow | undefined,
  options: { pageUp?: boolean } = {},
): number | undefined {
  if (!SCROLL_KEYS.has(key.name)) return undefined;
  if (!window || window.total <= window.rows) return undefined;
  const last = window.total - window.rows;
  if (key.name === "pageup") return options.pageUp === false ? undefined : Math.max(0, window.offset - window.rows);
  if (key.name === "pagedown") return Math.min(last, window.offset + window.rows);
  if (key.name === "home" && key.ctrl) return 0;
  if (key.name === "end" && key.ctrl) return last;
  return undefined;
}

/** The queue in the title of the panel: the first of several requests is the one shown. */
export function queueLabel(length: number | undefined): string {
  return length !== undefined && length > 1 ? ` (1 of ${length})` : "";
}

/**
 * The first line of the window that has the given row in it, moved from the given one
 * by the least that does it. A row taller than the window shows its first lines.
 */
export function offsetKeepingRow(
  window: BodyWindow | undefined,
  key: string | undefined,
  offset: number,
): number {
  const anchor = window && key ? window.anchors.get(key) : undefined;
  if (!window || !anchor) return offset;
  if (anchor[0] < window.offset) return anchor[0];
  if (anchor[1] > window.offset + window.rows) return Math.max(0, anchor[1] - window.rows);
  return offset;
}

function expandTabs(text: string): string {
  if (!text.includes("\t")) return text;
  return text
    .split(LINE_BREAK_PATTERN)
    .map((line) => {
      let expanded = "";
      let column = 0;
      for (const char of line) {
        if (char === "\t") {
          const spaces = TAB_STOP_CELLS - (column % TAB_STOP_CELLS);
          expanded += " ".repeat(spaces);
          column += spaces;
        } else {
          expanded += char;
          column += displayWidth(char);
        }
      }
      return expanded;
    })
    .join("\n");
}

/** A word longer than a line is cut by cells, never through a character of two cells. */
function splitByCells(word: string, limit: number): string[] {
  if (displayWidth(word) <= limit) return [word];
  const pieces: string[] = [];
  let piece = "";
  let width = 0;
  for (const char of word) {
    const charWidth = displayWidth(char);
    if (width + charWidth > limit && piece) {
      pieces.push(piece);
      piece = "";
      width = 0;
    }
    piece += char;
    width += charWidth;
  }
  if (piece) pieces.push(piece);
  return pieces.length > 0 ? pieces : [word];
}
