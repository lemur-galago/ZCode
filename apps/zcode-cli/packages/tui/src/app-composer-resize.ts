import type { MouseEvent, Renderable } from "@mbears/opentui-core";
import { capturePointer } from "./app-sidebar-scrollbar.js";

// Local patch (composer-mouse-resize): the top border of the composer frame is
// a drag handle. Pull it up and the field grows, down and it shrinks; the
// transcript gives and takes the rows. Until the first drag the field is sized
// exactly as before, from the draft alone.

/** The rows the editor of a field may have. */
export type ComposerRowLimits = { max: number; min: number };

/** A drag of the frame in progress: where it started, what it may do and where it has got to. */
export type ComposerFrameDrag = {
  limits: ComposerRowLimits;
  // Set once the drag moved the border.
  rows?: number;
  startY: number;
  startRows: number;
};

export type ComposerFrameState = {
  editorRows: number;
  frame: Renderable | null;
  limits: ComposerRowLimits;
};

/**
 * Mouse handlers of the composer frame. `read()` is asked at every event, so
 * the handlers stay the same while the field changes; `onResize` gets the rows
 * the editor is to show while the border moves, and `onEnd` the rows a drag
 * that moved the border ends with - once, however it ends.
 */
export function createComposerFrameDrag(
  read: () => ComposerFrameState,
  onResize: (rows: number) => void,
  onEnd?: (rows: number) => void,
): {
  mouseDown: (event: MouseEvent) => void;
  mouseDrag: (event: MouseEvent) => void;
  mouseOut: () => void;
  mouseUp: () => void;
} {
  let drag: ComposerFrameDrag | undefined;
  const end = () => {
    const finished = drag;
    drag = undefined;
    if (finished?.rows !== undefined) onEnd?.(finished.rows);
  };
  return {
    mouseDown(event) {
      // Any press on the frame ends a drag that lost its release.
      end();
      const { editorRows, frame, limits } = read();
      if (!frame || frame.isDestroyed) return;
      // Only the top border row is the handle, and only for the plain left
      // button: Shift is the selection of the terminal itself and Ctrl extends
      // the selection of the TUI.
      if (
        event.button !== 0 ||
        event.modifiers.ctrl ||
        event.modifiers.alt ||
        event.modifiers.shift
      ) {
        return;
      }
      if (event.y !== frame.y) return;
      // The handle is a control: the press is neither a selection nor a copy,
      // and the frame keeps the pointer until the release, wherever it goes - a
      // drag that enlarges the field leaves the frame at its first move.
      event.stopPropagation();
      event.preventDefault();
      capturePointer(frame);
      drag = { limits, startY: event.y, startRows: editorRows };
    },
    mouseDrag(event) {
      if (!drag || event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const rows = draggedEditorRows(drag, event.y);
      drag.rows = rows;
      onResize(rows);
    },
    mouseOut: end,
    mouseUp: end,
  };
}

/**
 * Editor rows for the frame top dragged from where the drag started to row
 * `y`, between the limits of the drag.
 */
export function draggedEditorRows(drag: ComposerFrameDrag, y: number): number {
  const rows = drag.startRows + drag.startY - y;
  return Math.min(drag.limits.max, Math.max(drag.limits.min, Math.floor(rows)));
}
