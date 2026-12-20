// Local patch (approval-scrollbar): the scrollbar of the body of the panel of an approval or a
// question. The body was a window that the keys moved, and a line of text under the options was
// all that said where in the body the window was. A column one cell wide lies in the right
// padding of the panel now, as tall as the rows of the window, and draws the thumb the way the
// sidebar does: filled cells in the color of the muted text, and no track. Its length is the
// share of the body the window shows, its place is where the window is in the body. The thumb
// is dragged, a press beside it jumps there, and a turn of the wheel over the panel moves the
// window by three lines.
//
// The column lies over the padding and not in a row with the text: the lines of the body keep
// the width they were wrapped in, and the column covers no character of them.
//
// The column is a component of its own, rendered by React. The panels are plain functions -
// tests and embedded hosts call them as such - and the drag of the thumb is a state that has
// to live from one drawing of the panel to the next.

import type { ColorInput, MouseEvent, OptimizedBuffer, Renderable } from "@mbears/opentui-core";
import React from "react";
import {
  WHEEL_LINES,
  wheeledWindowOffset,
  WINDOW_SCROLLBAR_ID,
  windowThumbGeometry,
  type BodyWindow,
} from "./app-approval-window.js";
import { createThumbDrag, scrollbarColor, type ThumbTrack } from "./app-sidebar-scrollbar.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const noScroll = (): void => {};
const noTurn = (): void => {};

export type PanelScrollbarProps = {
  /** Moves the window of the body to the given first line. */
  onScroll: ((offset: number) => void) | undefined;
  /** The color of the thumb, read at every drawing: the palette follows the theme of the moment. */
  thumbColor: () => ColorInput;
  /** The rows between the inner edge of the top border of the panel and the window of its body. */
  top: number;
  /** The window of the body as it is drawn. Undefined when the body fits: there is nothing to scroll. */
  window: BodyWindow | undefined;
};

/** The last drawing of the panel, for the handlers and the drawing of the column. */
type Drawn = {
  /** The renderable of the column: where the track is on screen. */
  column: Renderable | undefined;
  onScroll: ((offset: number) => void) | undefined;
  thumbColor: () => ColorInput;
  window: BodyWindow | undefined;
};

/** The track of the thumb: the column is the track, the window is the scroll state. */
function trackOf(drawn: Drawn): ThumbTrack | undefined {
  const { column, window: current } = drawn;
  if (!current || !column) return undefined;
  return {
    content: current.total,
    rows: current.rows,
    screenTop: column.y,
    scrollTop: current.offset,
    viewport: current.rows,
    scrollTo: drawn.onScroll ?? noScroll,
  };
}

type Handlers = {
  drag: (this: Renderable, event: MouseEvent) => void;
  draw: (this: Renderable, buffer: OptimizedBuffer) => void;
  hover: (this: Renderable, event: MouseEvent) => void;
  press: (this: Renderable, event: MouseEvent) => void;
  release: (this: Renderable, event: MouseEvent) => void;
};

export function PanelScrollbar({
  onScroll,
  thumbColor,
  top,
  window,
}: PanelScrollbarProps): React.ReactElement | null {
  // The handlers are made once: they read the drawing of the moment.
  const drawn = React.useRef<Drawn>({ column: undefined, onScroll, thumbColor, window });
  drawn.current.onScroll = onScroll;
  drawn.current.thumbColor = thumbColor;
  drawn.current.window = window;
  const handlers = React.useRef<Handlers | undefined>(undefined);
  if (handlers.current === undefined) {
    const drag = createThumbDrag(() => trackOf(drawn.current));
    // The pointer came to the column: it is where the thumb is dragged from.
    const at = (move: (event: MouseEvent) => void) =>
      function (this: Renderable, event: MouseEvent): void {
        drawn.current.column = this;
        move.call(this, event);
      };
    handlers.current = {
      drag: at(drag.drag),
      draw(this, buffer) {
        drawn.current.column = this;
        const current = drawn.current;
        const thumb = current.window && windowThumbGeometry(current.window);
        if (!thumb) return;
        buffer.fillRect(
          this.x,
          this.y + thumb.start,
          this.width,
          thumb.size,
          scrollbarColor(current.thumbColor()),
        );
      },
      // Movement without a button: a release that never reached the column ends a drag.
      hover: at(drag.cancel),
      press: at(drag.mouseDown),
      release: at(drag.mouseUp),
    };
  }
  if (!window) return null;
  const { drag, draw, hover, press, release } = handlers.current;
  return h("box", {
    id: WINDOW_SCROLLBAR_ID,
    key: "approval-scrollbar",
    onMouseDown: press,
    onMouseDrag: drag,
    onMouseMove: hover,
    onMouseUp: release,
    renderAfter: draw,
    selectable: false,
    style: { height: window.rows, position: "absolute", right: 0, top, width: 1 },
  });
}

/**
 * `onMouseScroll` of a panel whose body is a window. A turn of the wheel over the panel asks for
 * a move of three lines, and nothing behind the panel scrolls for that turn. The move is counted
 * where the state is, not here: turns that come before the panel is drawn again would start
 * from the same place. A turn that would not move the window is left alone.
 */
export function panelWheel(window: BodyWindow, onTurn: ((lines: number) => void) | undefined) {
  return function (this: Renderable, event: MouseEvent): void {
    if (wheeledWindowOffset(window, event.scroll?.direction) === undefined) return;
    event.stopPropagation();
    event.preventDefault();
    (onTurn ?? noTurn)(event.scroll?.direction === "up" ? -WHEEL_LINES : WHEEL_LINES);
  };
}
