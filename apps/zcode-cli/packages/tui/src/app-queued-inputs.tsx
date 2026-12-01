import type { TuiCopy } from "@zcode/i18n";
import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import React from "react";
import { DEFAULT_TUI_COPY } from "./app-locale.js";
import type { QueuedInput } from "./app-model.js";
import { palette } from "./app-model.js";
import { displayWidth, truncateDisplay } from "./app-terminal-width.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const QUEUED_INPUT_VISIBLE_COUNT = 3;
const QUEUED_INPUT_PANEL_CHROME_ROWS = 2;
const QUEUED_INPUT_HINT_ROWS = 1;
const QUEUED_INPUT_ROW_HEIGHT = 1;
// Local patch (terminal-steer-send-now): under the text of an input its button
// takes a row of its own, and a line separates that input from the next one.
const QUEUED_INPUT_SEND_NOW_ROWS = 1;
const QUEUED_INPUT_SEPARATOR_ROWS = 1;
// Local patch (terminal-queue-fold): the row under the list that names the
// inputs behind the fold.
const QUEUED_INPUT_FOLD_ROW_HEIGHT = 1;
export const QUEUED_INPUT_SEPARATOR = "─";
const QUEUED_INPUT_INDEX_WIDTH = 4;
const QUEUED_INPUT_FALLBACK_CONTENT_WIDTH = 80;
const QUEUED_INPUT_MIN_CONTENT_WIDTH = 12;
// Local patch (terminal-steer-send-now): the button of a row of the queue
// panel. One click asks the runtime to cut the step in flight short (the model
// request or the running tool batch) and to deliver THAT queued input into the
// same turn; the other queued inputs keep their places. A mouse-only control on
// purpose: no key can trigger it by accident, and the plain Enter keeps
// queueing as before.
export const QUEUED_SEND_NOW_LABEL = "[ Send now ]";

// Local patch (terminal-queue-fold): the panel drew its first inputs and named
// the rest behind a "+ N more queued" row that was plain text, so the button of
// the fourth input on could not be reached. The row is a toggle now: a click
// reveals every queued input, and the next click folds the list again. While
// the list is revealed it lies in a window of a fixed height, and a mouse wheel
// turn over the window scrolls the list when the inputs do not fit it. The
// fold state lives in the view, see useQueuedInputFold.
export const QUEUED_INPUT_FOLD_ROW_ID = "queued-input-fold";
export const QUEUED_INPUT_LIST_ID = "queued-input-list";
// The window of the list leaves these rows to the transcript and the composer,
// the share the list of the subagents leaves in the sidebar. It is never less
// than one input with its button and its line.
const QUEUED_INPUT_WINDOW_RESERVE_ROWS = 22;
const QUEUED_INPUT_WINDOW_MIN_ROWS = 3;

type QueuedSendNowHandler = (pendingInputId: string) => void;

export function QueuedInputPanel({
  contentWidth,
  copy = DEFAULT_TUI_COPY,
  expanded = false,
  inputs,
  listMaxRows,
  onToggleExpansion,
  onSendQueuedNow,
}: {
  contentWidth?: number;
  copy?: TuiCopy;
  // Local patch (terminal-queue-fold): whether the list is revealed, the rows
  // it may take while it is, and the click on the row that folds it. Without
  // the handler that row stays the plain text it always was.
  expanded?: boolean;
  inputs: QueuedInput[];
  listMaxRows?: number;
  onToggleExpansion?: () => void;
  // Local patch (terminal-steer-send-now): without the handler no row draws a button.
  onSendQueuedNow?: QueuedSendNowHandler;
}): React.ReactElement | null {
  if (inputs.length === 0) return null;

  // The inputs behind the fold, the same rows whether they are shown or not:
  // the fold row names them and is the way back.
  const hiddenCount = Math.max(0, inputs.length - QUEUED_INPUT_VISIBLE_COUNT);
  const rowContentWidth = normalizeQueuedInputContentWidth(contentWidth);
  const sendNow = onSendQueuedNow !== undefined && queuedSendNowFits(rowContentWidth);
  const listRows = queuedInputListRows(inputs.length, expanded, listMaxRows, sendNow);
  // Local patch (terminal-queue-fold): folded, the first inputs are the rows
  // of the panel as before; revealed, they lie in the window.
  const shown = expanded ? inputs : inputs.slice(0, QUEUED_INPUT_VISIBLE_COUNT);
  const rows = shown.flatMap((input, index) => {
    // Local patch (terminal-steer-send-now): the panel used to have one
    // button that sent the whole queue. A row now hands its own id to the
    // runtime and sends only its input.
    const row = h(QueuedInputRow, {
      contentWidth: rowContentWidth,
      input,
      key: input.id,
      onSendNow: onSendQueuedNow && sendNow ? () => onSendQueuedNow(input.id) : undefined,
      position: index + 1,
    });
    // Local patch (terminal-steer-send-now): the line between this input and
    // the next one; there is none under the last.
    return sendNow && index < shown.length - 1
      ? [row, h(QueuedInputSeparator, { key: `separator-${input.id}`, width: rowContentWidth })]
      : [row];
  });

  return h(
    "box",
    {
      title: copy.input.queuedTitle(inputs.length),
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.border,
        flexDirection: "column",
        height:
          QUEUED_INPUT_PANEL_CHROME_ROWS +
          QUEUED_INPUT_HINT_ROWS +
          listRows +
          (hiddenCount > 0 ? QUEUED_INPUT_FOLD_ROW_HEIGHT : 0),
        marginBottom: 1,
        paddingLeft: 1,
        paddingRight: 1,
        width: "100%",
      },
    },
    h("text", { key: "hint", style: { fg: palette.muted } }, copy.input.queuedSubmitHint),
    expanded
      ? h(
          "scrollbox",
          {
            id: QUEUED_INPUT_LIST_ID,
            focused: false,
            ref: hideQueuedListScrollbar,
            scrollX: false,
            style: { height: listRows, contentOptions: { flexDirection: "column" } },
          },
          ...rows,
        )
      : rows,
    hiddenCount > 0
      ? QueuedInputFoldRow({
          copy,
          count: hiddenCount,
          expanded,
          onToggle: onToggleExpansion,
        })
      : null,
  );
}

/**
 * Whether the list of the queue panel is revealed, for one view. The state
 * lives in the view and not in the panel: the panel and the composer area are
 * called as plain functions by tests and embedded hosts, and the fold is a
 * state of the UI, not of the queue. An empty queue folds the list, so the
 * next one starts with its first rows; while inputs remain the state stays, so
 * that they can be picked one after the other.
 */
export function useQueuedInputFold(inputCount: number): { expanded: boolean; toggle: () => void } {
  const [expanded, setExpanded] = React.useState(false);
  React.useEffect(() => {
    if (inputCount === 0) setExpanded(false);
  }, [inputCount]);
  const toggle = React.useCallback(() => setExpanded((current) => !current), []);
  return { expanded, toggle };
}

export function upsertQueuedInput(
  current: QueuedInput[],
  input: QueuedInput,
  options: { preserveExistingText?: boolean } = {},
): QueuedInput[] {
  const existingIndex = current.findIndex((item) => item.id === input.id);
  if (existingIndex === -1) return [...current, input];

  const existing = current[existingIndex]!;
  const nextInput = {
    ...existing,
    ...input,
    text: options.preserveExistingText && existing.text ? existing.text : input.text,
  };
  if (existing.id === nextInput.id && existing.text === nextInput.text) return current;

  return [
    ...current.slice(0, existingIndex),
    nextInput,
    ...current.slice(existingIndex + 1),
  ];
}

export function removeQueuedInputs(current: QueuedInput[], ids: readonly string[]): QueuedInput[] {
  if (ids.length === 0) return current;
  const idsToRemove = new Set(ids);
  return current.filter((input) => !idsToRemove.has(input.id));
}

/** The rows the given inputs take: their texts, the buttons under them and the lines between them. */
export function queuedInputRows(inputCount: number, sendNow: boolean): number {
  const count = Math.max(0, inputCount);
  // Local patch (terminal-steer-send-now): the button row of every input and
  // the line between two of them.
  const sendNowRows = sendNow ? count * QUEUED_INPUT_SEND_NOW_ROWS : 0;
  const separatorRows = sendNow ? Math.max(0, count - 1) * QUEUED_INPUT_SEPARATOR_ROWS : 0;
  return count * QUEUED_INPUT_ROW_HEIGHT + sendNowRows + separatorRows;
}

/**
 * Local patch (terminal-queue-fold): the rows of the list of the panel. Folded,
 * they are the rows of the first inputs. Revealed, they are the rows of every
 * input, cut to the window the list may take; without a window every row shows.
 */
export function queuedInputListRows(
  inputCount: number,
  expanded: boolean,
  listMaxRows: number | undefined,
  sendNow: boolean,
): number {
  if (!expanded) return queuedInputRows(Math.min(inputCount, QUEUED_INPUT_VISIBLE_COUNT), sendNow);
  const rows = queuedInputRows(inputCount, sendNow);
  return listMaxRows === undefined ? rows : Math.min(rows, Math.max(1, Math.floor(listMaxRows)));
}

/**
 * Local patch (terminal-queue-fold): the rows the revealed list may take in a
 * terminal of the given height, for the transcript and the composer to keep
 * theirs. The rule is the one of the list of the subagents in the sidebar.
 */
export function queuedInputListMaxRows(terminalHeight: number): number {
  return Math.max(
    QUEUED_INPUT_WINDOW_MIN_ROWS,
    Math.floor(terminalHeight) - QUEUED_INPUT_WINDOW_RESERVE_ROWS,
  );
}

/**
 * Local patch (terminal-queue-fold): the ref of the window of the list. The
 * window draws no slider: its thumb would be the stock one, which the font of
 * the user renders as small squares (see the scrollbar of the sidebar). An
 * input cut by the bottom of the window says that there is more below. The
 * visible flag is set through the ref, as the sidebar does, so that the slider
 * does not show itself again once the list grows.
 */
export function hideQueuedListScrollbar(box: ScrollBoxRenderable | null): void {
  if (box && !box.isDestroyed) box.verticalScrollBar.visible = false;
}

// Local patch (terminal-steer-send-now): whether a row is wide enough for the
// button under its text, after the index. A narrower panel draws none, instead
// of painting over the border of the panel.
function queuedSendNowFits(rowContentWidth: number): boolean {
  return rowContentWidth - QUEUED_INPUT_INDEX_WIDTH >= QUEUED_SEND_NOW_LABEL.length;
}

// queued-input-collapse: queued rows have a fixed height of one line, so a
// multi-line queued message would wrap and paint over the rows below.
// Collapse every line break into a separator before width truncation.
function collapseQueuedInputText(text: string): string {
  return text.replace(/\r\n|\r|\n/g, " / ");
}

function QueuedInputRow({
  contentWidth,
  input,
  onSendNow,
  position,
}: {
  contentWidth: number;
  input: QueuedInput;
  // Local patch (terminal-steer-send-now): the click target of this row's button; absent when the row draws none.
  onSendNow?: () => void;
  position: number;
}): React.ReactElement {
  const indexLabel = `${position}.`;
  const collapsedText = collapseQueuedInputText(input.text);
  const textWidth = Math.max(
    QUEUED_INPUT_MIN_CONTENT_WIDTH,
    contentWidth - QUEUED_INPUT_INDEX_WIDTH,
  );
  const text = truncateDisplay(collapsedText, textWidth);

  const textRow = h(
    "box",
    {
      style: {
        alignItems: "center",
        flexDirection: "row",
        height: QUEUED_INPUT_ROW_HEIGHT,
        width: "100%",
      },
    },
    h(
      "text",
      {
        style: {
          fg: palette.accent,
          flexShrink: 0,
          width: QUEUED_INPUT_INDEX_WIDTH,
        },
      },
      indexLabel.padEnd(QUEUED_INPUT_INDEX_WIDTH),
    ),
    h(
      "text",
      {
        style: {
          fg: palette.text,
          flexShrink: 1,
          minWidth: 1,
          width: displayWidth(text),
        },
      },
      text,
    ),
  );
  if (!onSendNow) return textRow;

  // Local patch (terminal-steer-send-now): the button sits on a row of its own
  // under the text, where the text starts, so that the text keeps the whole
  // width of the row. The bracketed label is the click target. The handler
  // stops the event, as the segments of the status row do, so that the press
  // does not move the focus or start a selection.
  return h(
    "box",
    {
      style: {
        flexDirection: "column",
        height: QUEUED_INPUT_ROW_HEIGHT + QUEUED_INPUT_SEND_NOW_ROWS,
        width: "100%",
      },
    },
    textRow,
    h(
      "box",
      {
        key: "send-now",
        style: {
          flexDirection: "row",
          height: QUEUED_INPUT_SEND_NOW_ROWS,
          paddingLeft: QUEUED_INPUT_INDEX_WIDTH,
          width: "100%",
        },
      },
      h(
        "text",
        {
          onMouseDown: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
            event.preventDefault();
            event.stopPropagation();
            onSendNow();
          },
          style: { fg: palette.accent, flexShrink: 0 },
        },
        QUEUED_SEND_NOW_LABEL,
      ),
    ),
  );
}

// Local patch (terminal-steer-send-now): a line in the color of the border of
// the panel between two inputs, so that a text and the button under it read
// as one input.
function QueuedInputSeparator({ width }: { width: number }): React.ReactElement {
  return h(
    "box",
    { style: { flexDirection: "row", height: QUEUED_INPUT_SEPARATOR_ROWS, width: "100%" } },
    h(
      "text",
      { style: { fg: palette.border, flexShrink: 0 } },
      QUEUED_INPUT_SEPARATOR.repeat(width),
    ),
  );
}

// Local patch (terminal-queue-fold): the row under the list names the inputs
// behind the fold, and is the way back once they are revealed. Its contract is
// the one of the fold row of a list of the sidebar: the click is not a
// selection copy, and without the handler it is the plain text it always was.
function QueuedInputFoldRow({
  copy,
  count,
  expanded,
  onToggle,
}: {
  copy: TuiCopy;
  count: number;
  expanded: boolean;
  onToggle?: () => void;
}): React.ReactElement {
  return h(
    "text",
    {
      id: QUEUED_INPUT_FOLD_ROW_ID,
      ...(onToggle
        ? {
            onMouseUp: (event: { stopPropagation?: () => void }) => {
              event.stopPropagation?.();
              onToggle();
            },
            selectable: false,
          }
        : {}),
      style: { fg: onToggle ? palette.accent : palette.muted },
    },
    // The copy tables name the hidden inputs but have no way back. This fork
    // runs the English copy, so the fold-back row is English here, as in the
    // sidebar.
    expanded ? `-${count} less` : copy.input.queuedMore(count),
  );
}

function normalizeQueuedInputContentWidth(contentWidth?: number): number {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) {
    return QUEUED_INPUT_FALLBACK_CONTENT_WIDTH;
  }
  return Math.max(QUEUED_INPUT_MIN_CONTENT_WIDTH, Math.floor(contentWidth));
}
