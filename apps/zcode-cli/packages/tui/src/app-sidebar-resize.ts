import type { MouseEvent, Renderable } from "@mbears/opentui-core";
import type { TuiWriteLayout } from "./types.js";
import { capturePointer } from "./app-sidebar-scrollbar.js";
import type { SidebarWidthLimits } from "./app-sidebar-layout.js";

// Local patch (sidebar-mouse-resize): the left edge of the sidebar is a drag
// handle, two columns wide: the padding column of the sidebar and the column
// beside it. Pull it left and the sidebar grows, right and it shrinks - not
// below the stock width. Docked, the main area gives and takes the columns;
// in the narrow overlay the sidebar covers more or less of it. Until the
// first drag the sidebar is exactly as wide as before.

export const SIDEBAR_EDGE_ID = "sidebar-edge";
/** The columns of the handle that lie outside the sidebar: the one between it and the main area. */
export const SIDEBAR_EDGE_OUTSIDE_COLUMNS = 1;
/** Two: that column and the padding column of the sidebar. */
export const SIDEBAR_EDGE_WIDTH = 2;

/** What a press on the edge needs to know: how wide the sidebar is and how far the edge may go. */
export type SidebarEdgeState = {
  limits: SidebarWidthLimits;
  width: number;
};

/** A drag of the edge in progress: where it started, what it may do and where it has got to. */
export type SidebarEdgeDrag = {
  limits: SidebarWidthLimits;
  startX: number;
  startWidth: number;
  // Set once the drag moved the pointer, whether or not that moved the edge.
  width?: number;
};

/** The handlers of the handle; `this` is the handle itself. */
export type SidebarEdge = {
  mouseDown: (this: Renderable, event: MouseEvent) => void;
  mouseDrag: (event: MouseEvent) => void;
  mouseOut: () => void;
  mouseUp: () => void;
};

/**
 * Mouse handlers of the edge. `read()` is asked at every event, so the
 * handlers stay the same while the sidebar changes; `onResize` gets the width
 * the sidebar is to have while the edge moves, and `onEnd` the width a drag
 * that changed it ends with - once, however it ends.
 */
export function createSidebarEdgeDrag(
  read: () => SidebarEdgeState,
  onResize: (width: number) => void,
  onEnd?: (width: number) => void,
): SidebarEdge {
  let drag: SidebarEdgeDrag | undefined;
  const end = () => {
    const finished = drag;
    drag = undefined;
    // A drag that came back to where it started kept the width it found.
    if (finished?.width === undefined || finished.width === finished.startWidth) return;
    onEnd?.(finished.width);
  };
  return {
    mouseDown(this, event) {
      // Any press on the edge ends a drag that lost its release.
      end();
      // Only the plain left button: Shift is the selection of the terminal
      // itself and Ctrl extends the selection of the TUI.
      if (
        event.button !== 0 ||
        event.modifiers.ctrl ||
        event.modifiers.alt ||
        event.modifiers.shift
      ) {
        return;
      }
      const { limits, width } = read();
      // The edge is a control: the press is neither a selection nor a copy,
      // and the handle keeps the pointer until the release, wherever it goes -
      // a drag that widens the sidebar moves the edge away from under the
      // pointer at its first move.
      event.stopPropagation();
      event.preventDefault();
      capturePointer(this);
      drag = { limits, startWidth: width, startX: event.x };
    },
    mouseDrag(event) {
      if (!drag || event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const width = draggedSidebarWidth(drag, event.x);
      drag.width = width;
      onResize(width);
    },
    mouseOut: end,
    mouseUp: end,
  };
}

/**
 * The width for the edge dragged from where the drag started to column `x`,
 * between the limits of the drag. The sidebar is on the right: the further
 * left the pointer, the wider it is.
 */
export function draggedSidebarWidth(drag: SidebarEdgeDrag, x: number): number {
  const width = drag.startWidth + drag.startX - x;
  return Math.min(drag.limits.max, Math.max(drag.limits.min, Math.floor(width)));
}

/**
 * Reports the width a drag ended with to the host, for the next run. A writer
 * that throws or rejects is no trouble: the width lasts for the session.
 */
export function keepSidebarWidth(writeLayout: TuiWriteLayout | undefined, width: number): void {
  if (!writeLayout) return;
  try {
    void Promise.resolve(writeLayout({ sidebarWidth: width })).catch(() => undefined);
  } catch {
    // Nothing to keep it for.
  }
}
