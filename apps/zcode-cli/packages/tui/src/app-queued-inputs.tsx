import type { TuiCopy } from "@zcode/i18n";
import { CliRenderEvents, type Renderable, type ScrollBoxRenderable } from "@mbears/opentui-core";
import { useRenderer } from "@mbears/opentui-react";
import React from "react";
import { APP_MAIN_VERTICAL_PADDING_ROWS } from "./app-components.js";
import { DEFAULT_TUI_COPY } from "./app-locale.js";
import { INPUT_CHROME_ROWS, INPUT_MIN_EDITOR_ROWS, INPUT_PANE_ID } from "./app-input-pane.js";
import { ACTIVE_STATUS_HEIGHT } from "./app-input-status.js";
import type { QueuedInput } from "./app-model.js";
import { palette } from "./app-model.js";
import { trackScrollThumb } from "./app-transcript-scrollbar.js";
import { TRANSCRIPT_MARGIN_BOTTOM, TRANSCRIPT_MIN_HEIGHT } from "./app-transcript-components.js";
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
// Local patch (terminal-queue-fit): the blank row under the panel.
const QUEUED_INPUT_PANEL_MARGIN_ROWS = 1;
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
// Local patch (terminal-queue-delete): the delete button of a row, next to its
// Send now. It removes the queued input of the row, and it takes two clicks:
// the first turns the label into a block that asks to confirm (the state is
// the one of useQueuedInputDelete), the second removes. A mouse-only control,
// like Send now.
export const QUEUED_DELETE_LABEL = "[ Delete ]";
export const QUEUED_DELETE_CONFIRM_LABEL = "[ Confirm ]";
// The cells between the two buttons. They take no click: a click meant for the
// edge of one button must not land on the other.
const QUEUED_DELETE_BUTTON_GAP = 4;

// Local patch (terminal-queue-fold): the panel drew its first inputs and named
// the rest behind a "+ N more queued" row that was plain text, so the button of
// the fourth input on could not be reached. The row is a toggle now: a click
// reveals every queued input, and the next click folds the list again. While
// the list is revealed it lies in a window of a fixed height, and a mouse wheel
// turn over the window scrolls the list when the inputs do not fit it. The
// fold state lives in the view, see useQueuedInputFold.
export const QUEUED_INPUT_FOLD_ROW_ID = "queued-input-fold";
export const QUEUED_INPUT_LIST_ID = "queued-input-list";
export const QUEUED_INPUT_PANEL_ID = "queued-input-panel";
// The id of the column of the main view, whose children useQueuedListTrim
// measures.
export const MAIN_VIEW_ID = "main-conversation-view";
// Local patch (terminal-queue-fit): the least rows of the revealed list. It is
// one input with its button and its line; below that the list gives no more,
// whatever else the column holds.
export const QUEUED_INPUT_WINDOW_MIN_ROWS = 3;

type QueuedSendNowHandler = (pendingInputId: string) => void;

export function QueuedInputPanel({
  contentWidth,
  copy = DEFAULT_TUI_COPY,
  expanded = false,
  inputs,
  listMaxRows,
  onToggleExpansion,
  onSendQueuedNow,
  onDeleteQueued,
  onQueuedDeleteClick,
  queuedDeleteArmedId,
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
  // Local patch (terminal-queue-delete): without the operation no row draws
  // the delete button. The click on it goes to the confirming state of the
  // view (useQueuedInputDelete), which names the input whose button is armed.
  onDeleteQueued?: QueuedSendNowHandler;
  onQueuedDeleteClick?: QueuedSendNowHandler;
  queuedDeleteArmedId?: string;
}): React.ReactElement | null {
  if (inputs.length === 0) return null;

  // The inputs behind the fold, the same rows whether they are shown or not:
  // the fold row names them and is the way back.
  const hiddenCount = Math.max(0, inputs.length - QUEUED_INPUT_VISIBLE_COUNT);
  const rowContentWidth = normalizeQueuedInputContentWidth(contentWidth);
  const sendNow = onSendQueuedNow !== undefined && queuedSendNowFits(rowContentWidth);
  // Local patch (terminal-queue-delete): the delete button sits on the row of
  // Send now: it needs that button, and room on the row for the both of them.
  const deleteButton =
    sendNow && onDeleteQueued !== undefined && queuedDeleteFits(rowContentWidth);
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
      // Local patch (terminal-queue-delete): the delete button of this row and
      // whether it is the armed one.
      onDeleteClick:
        deleteButton && onQueuedDeleteClick ? () => onQueuedDeleteClick(input.id) : undefined,
      deleteArmed: deleteButton && queuedDeleteArmedId === input.id,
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
      id: QUEUED_INPUT_PANEL_ID,
      title: copy.input.queuedTitle(inputs.length),
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.border,
        flexDirection: "column",
        height: queuedInputPanelHeight(inputs.length, expanded, listMaxRows, sendNow),
        marginBottom: QUEUED_INPUT_PANEL_MARGIN_ROWS,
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
            ref: trackQueuedListScroller,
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
 * Local patch (terminal-queue-fit): the rows of the panel around its list: the
 * two borders, the hint, and the fold row while there are inputs behind the
 * fold. The blank row under the panel is not in them, it is a margin.
 */
export function queuedInputPanelFixedRows(hasFoldRow: boolean): number {
  return (
    QUEUED_INPUT_PANEL_CHROME_ROWS +
    QUEUED_INPUT_HINT_ROWS +
    (hasFoldRow ? QUEUED_INPUT_FOLD_ROW_HEIGHT : 0)
  );
}

/** Local patch (terminal-queue-fit): the height of the panel. */
export function queuedInputPanelHeight(
  inputCount: number,
  expanded: boolean,
  listMaxRows: number | undefined,
  sendNow: boolean,
): number {
  return (
    queuedInputPanelFixedRows(inputCount > QUEUED_INPUT_VISIBLE_COUNT) +
    queuedInputListRows(inputCount, expanded, listMaxRows, sendNow)
  );
}

/**
 * Local patch (terminal-queue-fold, terminal-queue-fit): the rows the revealed
 * list may take in a terminal of the given height around a composer field of
 * `composerRows` rows. The window takes every row the column has left once the
 * panel around it, the frame of the composer, the status row under it and the
 * transcript at its least have theirs; a field dragged tall leaves the list
 * less. The first rule here was a fixed reserve of rows, which did not know
 * the size of the field: with the list at its cap the frame of the composer
 * and the status row under it were pushed off the screen.
 */
export function queuedInputListMaxRows(
  terminalHeight: number,
  composerRows: number = INPUT_MIN_EDITOR_ROWS,
): number {
  const columnRows = Math.floor(terminalHeight) - APP_MAIN_VERTICAL_PADDING_ROWS;
  const others =
    composerRows +
    INPUT_CHROME_ROWS +
    ACTIVE_STATUS_HEIGHT +
    TRANSCRIPT_MIN_HEIGHT +
    TRANSCRIPT_MARGIN_BOTTOM +
    QUEUED_INPUT_PANEL_MARGIN_ROWS;
  // The cap is for a list long enough to have inputs behind the fold.
  return Math.max(
    QUEUED_INPUT_WINDOW_MIN_ROWS,
    columnRows - others - queuedInputPanelFixedRows(true),
  );
}

/**
 * Local patch (terminal-queue-fit): the rows the panel takes while a queue is
 * shown, for the ceiling of the field to leave them. It is the panel folded -
 * the least the user can bring it to with one click - with its margin. The
 * revealed panel takes what the field leaves (see queuedInputListMaxRows), so
 * with the field at its ceiling the two fit and the transcript keeps its rows.
 */
export function queuedInputReservedRows(inputCount: number, sendNow: boolean): number {
  if (inputCount <= 0) return 0;
  return (
    queuedInputPanelFixedRows(inputCount > QUEUED_INPUT_VISIBLE_COUNT) +
    QUEUED_INPUT_PANEL_MARGIN_ROWS +
    queuedInputListRows(inputCount, false, undefined, sendNow)
  );
}

/**
 * Local patch (terminal-queue-fit): the rows cut from the cap of the revealed
 * list because the column holds a panel the cap knows nothing about - a
 * suggestion list, a file mention, a selection. The cap is computed from the
 * transcript, the frame of the composer and the status row; a panel in
 * addition to them is only known once a frame is laid out. After each frame
 * this measures the rows such panels take between the queue panel and the
 * frame of the composer, and the window gives up as many, never below its
 * least. The
 * list is the one part of the column that can be shorter without losing
 * anything, the wheel reaches its end. The overflow of the column is no
 * measure for this: the transcript grows into every row the list gives up.
 */
export function useQueuedListTrim(panelShown: boolean): number {
  const renderer = useRenderer();
  const [trim, setTrim] = React.useState(0);
  const latest = React.useRef({ panelShown, trim });
  React.useLayoutEffect(() => {
    latest.current = { panelShown, trim };
  });
  const columnRef = React.useRef<Renderable | undefined>(undefined);

  React.useEffect(() => {
    const onFrame = () => {
      const state = latest.current;
      if (!state.panelShown) {
        if (state.trim > 0) setTrim(0);
        return;
      }
      // The column is looked up once: it lives as long as the view.
      const column =
        columnRef.current && !columnRef.current.isDestroyed
          ? columnRef.current
          : (columnRef.current = renderer.root?.findDescendantById(MAIN_VIEW_ID));
      if (!column) return;
      const others = queuedListExtraRows(column);
      if (others !== state.trim) setTrim(others);
    };
    renderer.on(CliRenderEvents.FRAME, onFrame);
    return () => {
      renderer.off(CliRenderEvents.FRAME, onFrame);
    };
  }, [renderer]);

  return trim;
}

/**
 * Local patch (terminal-queue-fit, terminal-queue-order): the rows the
 * children of the main column take between the queue panel and the frame of
 * the composer. The panel comes first in the composer area, right under the
 * transcript; the lists of suggestions lie between it and the field, and they
 * are what the cap of the list did not count.
 */
export function queuedListExtraRows(column: Renderable): number {
  const children = column.getChildren();
  const panel = children.find((child) => child.id === QUEUED_INPUT_PANEL_ID);
  const frame = children.find((child) => child.id === INPUT_PANE_ID);
  if (!panel || !frame || panel.isDestroyed || frame.isDestroyed) return 0;
  return Math.max(0, frame.y - (panel.y + panel.height + QUEUED_INPUT_PANEL_MARGIN_ROWS));
}

/**
 * Local patch (terminal-queue-fit): the ref of the window of the list. The
 * stock slider is kept for its column, which shows itself while the list is
 * longer than the window, but its thumb is drawn like the one of the
 * transcript: the stock thumb is made of block glyphs, which the font of the
 * user renders as small squares. Before this the slider was hidden altogether,
 * and a list longer than its window gave no sign of where its rows were.
 */
export function trackQueuedListScroller(box: ScrollBoxRenderable | null): void {
  trackScrollThumb(box, { background: () => palette.panel, thumb: () => palette.muted });
}

// Local patch (terminal-steer-send-now): whether a row is wide enough for the
// button under its text, after the index. A narrower panel draws none, instead
// of painting over the border of the panel.
function queuedSendNowFits(rowContentWidth: number): boolean {
  return rowContentWidth - QUEUED_INPUT_INDEX_WIDTH >= QUEUED_SEND_NOW_LABEL.length;
}

// Local patch (terminal-queue-delete): whether a row is wide enough for the
// delete button after Send now, in the longer of its two labels. A narrower
// row draws Send now alone.
function queuedDeleteFits(rowContentWidth: number): boolean {
  const label = Math.max(QUEUED_DELETE_LABEL.length, QUEUED_DELETE_CONFIRM_LABEL.length);
  return (
    rowContentWidth - QUEUED_INPUT_INDEX_WIDTH >=
    QUEUED_SEND_NOW_LABEL.length + QUEUED_DELETE_BUTTON_GAP + label
  );
}

// queued-input-collapse: queued rows have a fixed height of one line, so a
// multi-line queued message would wrap and paint over the rows below.
// Collapse every line break into a separator before width truncation.
function collapseQueuedInputText(text: string): string {
  return text.replace(/\r\n|\r|\n/g, " / ");
}

function QueuedInputRow({
  contentWidth,
  deleteArmed,
  input,
  onDeleteClick,
  onSendNow,
  position,
}: {
  contentWidth: number;
  // Local patch (terminal-queue-delete): whether the delete button of this row
  // is the armed one.
  deleteArmed: boolean;
  input: QueuedInput;
  // Local patch (terminal-queue-delete): the click target of the delete button; absent when the row draws none.
  onDeleteClick?: () => void;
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
  // Local patch (terminal-queue-delete): the delete button follows Send now at
  // a distance of cells that take no click. Its label is red; while it is the
  // armed one, the label is a block of that color that asks to confirm.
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
      ...(onDeleteClick
        ? [
            h(
              "text",
              {
                key: "delete-gap",
                style: { flexShrink: 0, width: QUEUED_DELETE_BUTTON_GAP },
              },
              " ".repeat(QUEUED_DELETE_BUTTON_GAP),
            ),
            h(
              "text",
              {
                key: "delete",
                onMouseDown: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onDeleteClick();
                },
                style: deleteArmed
                  ? { bg: palette.danger, fg: palette.panel, flexShrink: 0 }
                  : { fg: palette.danger, flexShrink: 0 },
              },
              deleteArmed ? QUEUED_DELETE_CONFIRM_LABEL : QUEUED_DELETE_LABEL,
            ),
          ]
        : []),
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
