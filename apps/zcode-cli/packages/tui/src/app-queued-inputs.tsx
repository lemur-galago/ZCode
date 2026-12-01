import type { TuiCopy } from "@zcode/i18n";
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

type QueuedSendNowHandler = (pendingInputId: string) => void;

export function QueuedInputPanel({
  contentWidth,
  copy = DEFAULT_TUI_COPY,
  inputs,
  onSendQueuedNow,
}: {
  contentWidth?: number;
  copy?: TuiCopy;
  inputs: QueuedInput[];
  // Local patch (terminal-steer-send-now): without the handler no row draws a button.
  onSendQueuedNow?: QueuedSendNowHandler;
}): React.ReactElement | null {
  if (inputs.length === 0) return null;

  const visible = inputs.slice(0, QUEUED_INPUT_VISIBLE_COUNT);
  const hiddenCount = Math.max(0, inputs.length - visible.length);
  const rowContentWidth = normalizeQueuedInputContentWidth(contentWidth);
  const sendNow = onSendQueuedNow !== undefined && queuedSendNowFits(rowContentWidth);

  return h(
    "box",
    {
      title: copy.input.queuedTitle(inputs.length),
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.border,
        flexDirection: "column",
        height: queuedInputPanelHeight(inputs.length, sendNow),
        marginBottom: 1,
        paddingLeft: 1,
        paddingRight: 1,
        width: "100%",
      },
    },
    h("text", { key: "hint", style: { fg: palette.muted } }, copy.input.queuedSubmitHint),
    ...visible.flatMap((input, index) => {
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
      return sendNow && index < visible.length - 1
        ? [row, h(QueuedInputSeparator, { key: `separator-${input.id}`, width: rowContentWidth })]
        : [row];
    }),
    hiddenCount > 0
      ? h("text", { key: "more", style: { fg: palette.muted } }, copy.input.queuedMore(hiddenCount))
      : null,
  );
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

function queuedInputPanelHeight(inputCount: number, sendNow: boolean): number {
  const visibleCount = Math.min(Math.max(0, inputCount), QUEUED_INPUT_VISIBLE_COUNT);
  const hiddenRows = inputCount > visibleCount ? 1 : 0;
  // Local patch (terminal-steer-send-now): the button row of every input and
  // the line between two of them.
  const sendNowRows = sendNow ? visibleCount * QUEUED_INPUT_SEND_NOW_ROWS : 0;
  const separatorRows = sendNow ? Math.max(0, visibleCount - 1) * QUEUED_INPUT_SEPARATOR_ROWS : 0;
  return (
    QUEUED_INPUT_PANEL_CHROME_ROWS +
    QUEUED_INPUT_HINT_ROWS +
    visibleCount * QUEUED_INPUT_ROW_HEIGHT +
    sendNowRows +
    separatorRows +
    hiddenRows
  );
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

function normalizeQueuedInputContentWidth(contentWidth?: number): number {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) {
    return QUEUED_INPUT_FALLBACK_CONTENT_WIDTH;
  }
  return Math.max(QUEUED_INPUT_MIN_CONTENT_WIDTH, Math.floor(contentWidth));
}
