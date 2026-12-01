import type { BoxRenderable, TextareaRenderable } from "@mbears/opentui-core";
import { useTerminalDimensions } from "@mbears/opentui-react";
import type { TuiCopy } from "@zcode/i18n";
import React from "react";
import { DEFAULT_TUI_COPY } from "./app-locale.js";
// Local patch (script-highlight): syntax colors in the composer.
import { useComposerHighlighting } from "./app-composer-highlight.js";
// Local patch (composer-mouse-resize): the drag of the top border.
import { createComposerFrameDrag, type ComposerRowLimits } from "./app-composer-resize.js";
import { palette } from "./app-model.js";
import { InputComposerStatus } from "./app-input-status.js";
import { wordWrappedLineCount } from "./app-terminal-width.js";
import type { TuiWriteLayout } from "./types.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

export const INPUT_DEFAULT_EDITOR_ROWS = 2;
export const INPUT_MIN_EDITOR_ROWS = INPUT_DEFAULT_EDITOR_ROWS;
export const INPUT_MAX_EDITOR_ROWS = 6;
const INPUT_FRAME_CHROME_ROWS = 3;
export const INPUT_PANE_STATUS_ROWS = 1;
// Local patch (terminal-queue-fit): exported for the queue panel, which sizes
// its window from the rows the frame of the composer takes.
export const INPUT_CHROME_ROWS = INPUT_FRAME_CHROME_ROWS + INPUT_PANE_STATUS_ROWS;
const INPUT_CONTENT_FALLBACK_WIDTH = 80;
const INPUT_MIN_CONTENT_WIDTH = 8;
const INPUT_PANE_HORIZONTAL_CHROME_WIDTH = 4;
// Local patch (composer-mouse-resize): the rows a dragged frame leaves to the
// rest of the screen - the four of its own chrome, the status row and the row
// under it, the row over the transcript, the blank row between the transcript
// and the frame, and ten rows of the transcript.
const INPUT_PANE_DRAG_RESERVE_ROWS = INPUT_CHROME_ROWS + 2 + 1 + 1 + 10;

export const INPUT_PANE_MIN_HEIGHT = INPUT_MIN_EDITOR_ROWS + INPUT_CHROME_ROWS;
export const INPUT_PANE_MAX_HEIGHT = INPUT_MAX_EDITOR_ROWS + INPUT_CHROME_ROWS;
export const INPUT_PANE_BORDER = true;
export const INPUT_PANE_BORDER_STYLE = "rounded";
// Local patch (terminal-queue-order): the id of the frame, for the view to
// measure what lies between the queue panel and the field.
export const INPUT_PANE_ID = "input-pane";
export const INPUT_PANE_STATUS_SPACER_STYLE = {
  flexGrow: 1,
  minHeight: 0,
} as const;

export const PROMPT_TEXTAREA_KEY_BINDINGS = [
  { name: "return", action: "submit" },
  // Ctrl+J (linefeed) inserts a newline; IDEA's terminal sends plain Esc+CR
  // for Shift+Enter with "Send Esc+CR on Shift+Enter" enabled, which OpenTUI
  // parses as return+meta.
  { name: "linefeed", action: "newline" },
  { name: "j", ctrl: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "return", shift: true, action: "newline" },
  { name: "linefeed", shift: true, action: "newline" },
  // Local patch (composer-select-all): OpenTUI maps Ctrl+A to the emacs
  // "start of the line" and selects the whole buffer on Cmd+A only, which no
  // Windows or Linux terminal has. Ctrl+A selects the unsent draft; Home
  // still goes to the start of the line.
  { name: "a", ctrl: true, action: "select-all" },
] as const;

export type PromptInputEditor = Pick<
  TextareaRenderable,
  | "cursorOffset"
  | "deleteRange"
  | "focus"
  | "focused"
  | "gotoBufferEnd"
  | "insertText"
  | "logicalCursor"
  | "plainText"
  | "setText"
>;

type DraftTextarea = Pick<PromptInputEditor, "gotoBufferEnd" | "plainText" | "setText">;

export function InputPane({
  busy,
  contentWidth,
  copy = DEFAULT_TUI_COPY,
  focused,
  // Local patch (composer-mouse-resize): the size the field was last dragged
  // to, and where a new one is reported for the next run.
  initialComposerRows,
  mode,
  model,
  onInput,
  onSubmit,
  editorRef,
  // Local patch (adddir-command): composer folder badge props, forwarded to
  // the composer status row.
  onStatusAddDirMouseDown,
  onStatusDirMouseDown,
  // Local patch (terminal-queue-fit): the rows the queue panel takes while it
  // is shown; the ceiling of the field leaves them, so that the two fit.
  reservedRows,
  resetCursorToEndVersion,
  thoughtLevel,
  value,
  workingDirectories,
  workingDirectory,
  writeLayout,
}: {
  busy: boolean;
  contentWidth?: number;
  copy?: TuiCopy;
  editorRef?: React.MutableRefObject<PromptInputEditor | null>;
  focused: boolean;
  // Local patch (composer-mouse-resize).
  initialComposerRows?: number;
  mode?: string;
  model: string;
  onInput: (value: string) => void;
  onSubmit: (value: string) => void;
  onStatusAddDirMouseDown?: (event: {
    preventDefault: () => void;
    stopPropagation: () => void;
  }) => void;
  onStatusDirMouseDown?: (event: {
    preventDefault: () => void;
    stopPropagation: () => void;
  }) => void;
  // Local patch (terminal-queue-fit).
  reservedRows?: number;
  resetCursorToEndVersion: number;
  thoughtLevel: string;
  value: string;
  workingDirectories?: readonly string[];
  workingDirectory?: string;
  // Local patch (composer-mouse-resize).
  writeLayout?: TuiWriteLayout;
}): React.ReactElement {
  const textareaRef = React.useRef<TextareaRenderable | null>(null);
  const appliedCursorToEndVersionRef = React.useRef(0);
  const syncingValueRef = React.useRef(false);
  // Local patch (composer-mouse-resize): the top border of the frame is a
  // drag handle. Until the first drag the rows are the stock ones, from the
  // draft alone - or, when the host kept one, the rows it kept; then the
  // dragged size is the floor of the field - see inputPaneDragLimits.
  const frameRef = React.useRef<BoxRenderable | null>(null);
  const [minEditorRows, setMinEditorRows] = React.useState<number | undefined>(() =>
    storedComposerRows(initialComposerRows),
  );
  const { height: terminalHeight } = useTerminalDimensions();
  // The ceiling of a drag does not depend on what the field was sized by.
  const dragLimits = React.useMemo(
    () => ({
      max: inputPaneMaxEditorRows(terminalHeight, reservedRows),
      min: INPUT_MIN_EDITOR_ROWS,
    }),
    [terminalHeight, reservedRows],
  );
  const rowLimits = inputPaneDragLimits(minEditorRows, terminalHeight, reservedRows);
  const editorRows = inputPaneEditorRows(
    value,
    contentWidth,
    minEditorRows,
    terminalHeight,
    reservedRows,
  );
  // The handlers are made once and outlive every render of the field, so the
  // drag they hold survives the redraws of its own steps; what a press needs
  // is read at the event, and so is the writer of the host.
  const frameDragState = React.useRef({ editorRows, limits: dragLimits, writeLayout });
  const [frameDrag] = React.useState(() =>
    createComposerFrameDrag(
      () => {
        const { editorRows: rows, limits } = frameDragState.current;
        return { editorRows: rows, frame: frameRef.current, limits };
      },
      setMinEditorRows,
      (rows) => keepComposerRows(frameDragState.current.writeLayout, rows),
    ),
  );
  React.useLayoutEffect(() => {
    frameDragState.current = { editorRows, limits: dragLimits, writeLayout };
  });

  const setTextareaRef = React.useCallback(
    (textarea: TextareaRenderable | null) => {
      textareaRef.current = textarea;
      if (editorRef) {
        // OpenTUI destroys the previous EditorView during keyed remounts; keep
        // the shared prompt editor ref aligned with the live textarea instance.
        editorRef.current = textarea;
      }
    },
    [editorRef],
  );

  // Local patch (composer-mouse-resize): the frame the top border of which is
  // dragged.
  const setFrameRef = React.useCallback((frame: BoxRenderable | null) => {
    frameRef.current = frame;
  }, []);

  React.useLayoutEffect(() => {
    if (!editorRef) return undefined;
    editorRef.current = textareaRef.current;
    return () => {
      editorRef.current = null;
    };
  }, [editorRef]);

  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    syncingValueRef.current = true;
    try {
      syncTextareaValue(textarea, value);
    } finally {
      syncingValueRef.current = false;
    }
  }, [value]);

  React.useLayoutEffect(() => {
    if (resetCursorToEndVersion <= 0) return;
    if (appliedCursorToEndVersionRef.current === resetCursorToEndVersion) return;
    appliedCursorToEndVersionRef.current = resetCursorToEndVersion;
    const textarea = textareaRef.current;
    if (textarea) moveInputCursorToEnd(textarea);
  }, [resetCursorToEndVersion, value]);

  // Local patch (script-highlight): fenced blocks and a draft that is a script
  // take syntax colors in the composer.
  useComposerHighlighting(textareaRef, value);

  const handleContentChange = React.useCallback(() => {
    if (syncingValueRef.current) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    // OpenTUI can echo a controlled setText as content-change after
    // sync finishes; treating that as user input exits history navigation.
    if (!shouldEmitTextareaInput(value, textarea.plainText)) return;
    onInput(textarea.plainText);
  }, [onInput, value]);

  const handleSubmit = React.useCallback(() => {
    onSubmit(textareaRef.current?.plainText ?? value);
  }, [onSubmit, value]);
  const title = inputPaneTitle(copy, mode);

  return h(
    "box",
    {
      id: INPUT_PANE_ID,
      title,
      // Local patch (composer-mouse-resize): the drag of the top border.
      ref: setFrameRef,
      onMouseDown: frameDrag.mouseDown,
      onMouseDrag: frameDrag.mouseDrag,
      onMouseOut: frameDrag.mouseOut,
      onMouseUp: frameDrag.mouseUp,
      style: inputPaneContainerStyle(focused, editorRows, rowLimits.max),
    },
    h("textarea", {
      focused,
      initialValue: value,
      keyBindings: PROMPT_TEXTAREA_KEY_BINDINGS,
      onContentChange: handleContentChange,
      onSubmit: handleSubmit,
      placeholder: inputPanePlaceholder(copy, busy),
      ref: setTextareaRef,
      style: inputPaneTextareaStyle(editorRows, rowLimits.max),
    }),
    h("box", { style: INPUT_PANE_STATUS_SPACER_STYLE }),
    h(InputComposerStatus, {
      contentWidth: inputPaneStatusContentWidth(contentWidth),
      model,
      thoughtLevel,
      // Local patch (adddir-command): folder badge ("+ name (+n)") at the
      // start of the composer status row.
      additionalDirectoryCount: workingDirectories?.length ?? 0,
      onStatusAddDirMouseDown,
      onStatusDirMouseDown,
      workingDirectory,
    }),
  );
}

export function inputPaneTitle(copy: TuiCopy, mode?: string): string {
  const title = mode ? formatInputModeLabel(mode) : copy.input.title;
  return ` ${title} `;
}

export function inputPanePlaceholder(copy: TuiCopy, busy: boolean): string {
  return busy ? copy.input.busyPlaceholder : copy.input.placeholder;
}

export function inputPaneEditorRows(
  value: string,
  contentWidth?: number,
  // Local patch (composer-mouse-resize): the dragged floor of the field and
  // the height of the terminal that limits it; without them the stock rows.
  minEditorRows?: number,
  terminalHeight?: number,
  // Local patch (terminal-queue-fit): the rows another panel takes.
  reservedRows = 0,
): number {
  const contentRows = Math.floor(
    wordWrappedLineCount(value, normalizeInputContentWidth(contentWidth)),
  );
  const limits = inputPaneDragLimits(minEditorRows, terminalHeight, reservedRows);
  return Math.min(limits.max, Math.max(limits.min, contentRows));
}

// Local patch (terminal-queue-fit): the rows the field has for a draft, from
// the size the host kept. The field draws them, and the view leaves them to
// the queue panel's window: one function, so the two cannot disagree.
export function currentEditorRows(
  value: string,
  contentWidth: number | undefined,
  keptRows: number | undefined,
  terminalHeight: number | undefined,
  reservedRows: number | undefined,
): number {
  return inputPaneEditorRows(
    value,
    contentWidth,
    storedComposerRows(keptRows),
    terminalHeight,
    reservedRows,
  );
}

// Local patch (composer-mouse-resize): the stock two to six rows of the editor.
export const INPUT_STOCK_ROW_LIMITS: ComposerRowLimits = {
  max: INPUT_MAX_EDITOR_ROWS,
  min: INPUT_MIN_EDITOR_ROWS,
};

// Local patch (composer-mouse-resize): the rows a drag may give the editor:
// the rest of the screen keeps its rows.
// Local patch (terminal-queue-fit): a panel shown in the column (the queue
// panel) keeps its rows as well.
export function inputPaneMaxEditorRows(
  terminalHeight: number | undefined,
  reservedRows = 0,
): number {
  if (terminalHeight === undefined || !Number.isFinite(terminalHeight)) {
    return INPUT_MAX_EDITOR_ROWS;
  }
  return Math.max(
    INPUT_MAX_EDITOR_ROWS,
    Math.floor(terminalHeight) - INPUT_PANE_DRAG_RESERVE_ROWS - Math.max(0, reservedRows),
  );
}

// Local patch (composer-mouse-resize): the rows the editor of a field may
// have once its frame was dragged. The dragged size is the floor of the
// field: below the stock six a draft that needs more still grows it, up to
// six; above them the field is exactly the dragged size, and a longer draft
// scrolls inside.
export function inputPaneDragLimits(
  minEditorRows: number | undefined,
  terminalHeight: number | undefined,
  reservedRows = 0,
): ComposerRowLimits {
  if (minEditorRows === undefined) return INPUT_STOCK_ROW_LIMITS;
  const min = Math.min(
    Math.max(INPUT_MIN_EDITOR_ROWS, minEditorRows),
    inputPaneMaxEditorRows(terminalHeight, reservedRows),
  );
  return { max: Math.max(INPUT_MAX_EDITOR_ROWS, min), min };
}

export function inputPaneHeight(editorRows: number, maxEditorRows = INPUT_MAX_EDITOR_ROWS): number {
  return clampEditorRows(editorRows, maxEditorRows) + INPUT_CHROME_ROWS;
}

export function inputPaneContainerStyle(
  focused: boolean,
  editorRows = INPUT_MIN_EDITOR_ROWS,
  // Local patch (composer-mouse-resize): the ceiling of the field.
  maxEditorRows = INPUT_MAX_EDITOR_ROWS,
): Record<string, unknown> {
  return {
    backgroundColor: palette.panel,
    border: INPUT_PANE_BORDER,
    borderColor: focused ? palette.accent : palette.border,
    borderStyle: INPUT_PANE_BORDER_STYLE,
    flexDirection: "column",
    height: inputPaneHeight(editorRows, maxEditorRows),
    maxHeight: inputPaneHeight(maxEditorRows, maxEditorRows),
    minHeight: INPUT_PANE_MIN_HEIGHT,
    paddingLeft: 1,
    paddingRight: 1,
  };
}

export function inputPaneTextareaStyle(
  editorRows: number,
  // Local patch (composer-mouse-resize): the ceiling of the field.
  maxEditorRows = INPUT_MAX_EDITOR_ROWS,
): Record<string, unknown> {
  return {
    focusedBackgroundColor: palette.panel,
    focusedTextColor: palette.text,
    height: clampEditorRows(editorRows, maxEditorRows),
    maxHeight: maxEditorRows,
    minHeight: INPUT_MIN_EDITOR_ROWS,
    placeholderColor: palette.muted,
    textColor: palette.text,
    width: "100%",
    wrapMode: "word",
  };
}

export function syncTextareaValue(textarea: DraftTextarea, value: string): boolean {
  if (textarea.plainText === value) return false;
  textarea.setText(value);
  moveInputCursorToEnd(textarea);
  return true;
}

export function shouldEmitTextareaInput(controlledValue: string, editorValue: string): boolean {
  return editorValue !== controlledValue;
}

export function moveInputCursorToEnd(input: Pick<TextareaRenderable, "gotoBufferEnd">): void {
  // OpenTUI controlled value updates can leave the previous cursor viewport in
  // place after history recall; gotoBufferEnd refreshes both cursor and scroll.
  input.gotoBufferEnd();
}

function normalizeInputContentWidth(contentWidth?: number): number {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) {
    return INPUT_CONTENT_FALLBACK_WIDTH;
  }
  return Math.max(INPUT_MIN_CONTENT_WIDTH, Math.floor(contentWidth));
}

function inputPaneStatusContentWidth(contentWidth?: number): number | undefined {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) return undefined;
  return Math.max(
    INPUT_MIN_CONTENT_WIDTH,
    Math.floor(contentWidth) - INPUT_PANE_HORIZONTAL_CHROME_WIDTH,
  );
}

// Local patch (composer-mouse-resize): the size the host kept for the field,
// when it is a usable one; the minimum at least.
export function storedComposerRows(rows: number | undefined): number | undefined {
  if (typeof rows !== "number" || !Number.isFinite(rows)) return undefined;
  return Math.max(INPUT_MIN_EDITOR_ROWS, Math.floor(rows));
}

// Local patch (composer-mouse-resize): the host keeps the size of the field
// for the next run. One that could not be kept is not worth a message.
function keepComposerRows(writeLayout: TuiWriteLayout | undefined, rows: number): void {
  if (!writeLayout) return;
  try {
    void Promise.resolve(writeLayout({ composerRows: rows })).catch(() => undefined);
  } catch {
    // A writer that throws in the call itself: the same failure.
  }
}

// Local patch (composer-mouse-resize): the stock clamping of the editor rows,
// with the ceiling of the field instead of a fixed one.
function clampEditorRows(rows: number, max: number): number {
  return Math.min(max, Math.max(INPUT_MIN_EDITOR_ROWS, Math.floor(rows)));
}

function formatInputModeLabel(mode: string): string {
  if (mode.length === 0) return mode;
  return `${mode.slice(0, 1).toUpperCase()}${mode.slice(1)}`;
}
