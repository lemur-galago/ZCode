import {
  MouseEvent,
  parseColor,
  type ColorInput,
  type OptimizedBuffer,
  type RGBA,
  type Renderable,
  type ScrollBoxRenderable,
} from "@mbears/opentui-core";

// Local patch (sidebar-scrollbar): the sidebar does not use the stock slider of
// its scroll box. That slider draws the thumb with the block glyphs, which the
// user's font renders as small squares ("beads"), and it sizes the thumb from
// a viewport size that it clamps to the scroll range while that range is still
// small: a sidebar that mounts with little content kept a viewport of one row,
// so the thumb came out short and sat in the middle of the track. This column
// draws the thumb with filled cells, in the theme color, from the real scroll
// state at draw time.

export const SIDEBAR_SCROLLBAR_ID = "sidebar-scrollbar";
export const SIDEBAR_SCROLLBAR_WIDTH = 1;

type ScrollState = { content: number; scrollTop: number; viewport: number };
/**
 * The state of a scroll box plus the rows a thumb travels on screen and the
 * way to scroll it. A thumb is drawn and dragged on a track.
 */
export type ThumbTrack = ScrollState & {
  rows: number;
  screenTop: number;
  scrollTo: (scrollTop: number) => void;
};
export type ThumbGeometry = { size: number; start: number };
type ScrollbarColumn = Renderable & { thumbColor?: ColorInput };

/**
 * The thumb of a track `trackHeight` rows high, in whole rows. Its length is
 * the share of the viewport in the content; it travels the rows the content
 * can scroll. Null while there is nothing to scroll.
 */
export function sidebarThumbGeometry(
  scroll: ScrollState,
  trackHeight: number,
): ThumbGeometry | null {
  if (!(scroll.content > scroll.viewport) || !(trackHeight >= 1)) return null;
  const size = Math.max(1, Math.round((trackHeight * scroll.viewport) / scroll.content));
  const travel = trackHeight - size;
  const start = Math.round((scroll.scrollTop / (scroll.content - scroll.viewport)) * travel);
  return { size, start: Math.max(0, Math.min(start, travel)) };
}

let scroller: ScrollBoxRenderable | undefined;
const sidebarDrag = createThumbDrag(scrollTrack);

/**
 * Ref of the scroll box: the scrollbar column reads its scroll state, and the
 * stock slider stays hidden - the setter, not an option, so that the slider
 * does not show itself again once the content grows.
 */
export function trackSidebarScroller(box: ScrollBoxRenderable | null): void {
  scroller = box && !box.isDestroyed ? box : undefined;
  sidebarDrag.cancel();
  if (scroller) scroller.verticalScrollBar.visible = false;
}

/** `renderAfter` of the scrollbar column: the thumb is drawn after the column. */
export function drawSidebarScrollbar(this: ScrollbarColumn, buffer: OptimizedBuffer): void {
  const track = scrollTrack();
  if (!track) return;
  const thumb = sidebarThumbGeometry(track, track.rows);
  if (!thumb) return;
  fillOnScreen(
    buffer,
    this.x,
    track.screenTop + thumb.start,
    this.width,
    thumb.size,
    scrollbarColor(this.thumbColor ?? DEFAULT_THUMB_COLOR),
  );
}

/**
 * Local patch (list-thumb-cut-top): a rectangle filled over the cells it has on screen. The
 * fill of the buffer draws nothing at all from a rectangle that starts above the screen or
 * left of it - a negative row or column - the part on screen included. A list of the sidebar
 * cut by its top edge has its slider there: the track and the thumb of the list were not
 * drawn, while the glyphs of the stock thumb, written cell by cell, stayed over the panel.
 * The rows and columns off the screen are cut off here, before the call.
 */
export function fillOnScreen(
  buffer: OptimizedBuffer,
  x: number,
  y: number,
  width: number,
  height: number,
  color: RGBA,
): void {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(buffer.width, x + width);
  const bottom = Math.min(buffer.height, y + height);
  if (right <= left || bottom <= top) return;
  buffer.fillRect(left, top, right - left, bottom - top, color);
}

/** A press on the column: on the thumb it starts a drag, on the track it jumps there. */
export function sidebarScrollbarMouseDown(this: Renderable, event: MouseEvent): void {
  sidebarDrag.mouseDown.call(this, event);
}

export function sidebarScrollbarDrag(this: Renderable, event: MouseEvent): void {
  sidebarDrag.drag.call(this, event);
}

export function sidebarScrollbarMouseUp(this: Renderable, event: MouseEvent): void {
  sidebarDrag.mouseUp.call(this, event);
}

export function sidebarScrollbarMove(): void {
  // Movement without a button: a release that never reached the column ends a drag.
  sidebarDrag.cancel();
}

export function sidebarScrollbarScroll(event: MouseEvent): void {
  // A wheel turn over the column scrolls the sections like anywhere else in the sidebar.
  if (scroller && !scroller.isDestroyed) scroller.processMouseEvent(new MouseEvent(scroller, event));
}

/**
 * Press, drag and release of a thumb one column wide. `read` yields the track
 * at call time; `undefined` leaves the pointer alone. One per scroll box: the
 * drag is a state of its own.
 */
export function createThumbDrag(read: () => ThumbTrack | undefined): {
  cancel: () => void;
  drag: (this: Renderable, event: MouseEvent) => void;
  mouseDown: (this: Renderable, event: MouseEvent) => void;
  mouseUp: (this: Renderable, event: MouseEvent) => void;
} {
  let dragging = false;
  let dragOffset = 0;

  function mouseDown(this: Renderable, event: MouseEvent): void {
    // The thumb is a control: the press is neither a selection nor a copy.
    event.stopPropagation();
    event.preventDefault();
    const track = read();
    dragging = track !== undefined;
    if (!track) return;
    const thumb = sidebarThumbGeometry(track, track.rows);
    if (!thumb) return;
    // One cell wide: the pointer is bound to the thumb for the drag, or the
    // first movement sideways would drop it.
    capturePointer(this);
    dragOffset = event.y - (track.screenTop + thumb.start);
    if (dragOffset < 0 || dragOffset >= thumb.size) {
      dragOffset = Math.floor(thumb.size / 2);
      scrollToPointer(track, event.y);
    }
  }

  function drag(this: Renderable, event: MouseEvent): void {
    if (!dragging) return;
    event.stopPropagation();
    event.preventDefault();
    const track = read();
    if (track) scrollToPointer(track, event.y);
  }

  function mouseUp(this: Renderable, event: MouseEvent): void {
    if (!dragging) return;
    drag.call(this, event);
    dragging = false;
  }

  /** Movement without a button, or another scroll box: a drag that never ended is over. */
  function cancel(): void {
    dragging = false;
  }

  /** Scrolls so that the thumb top lands `dragOffset` rows above the pointer. */
  function scrollToPointer(track: ThumbTrack, pointerY: number): void {
    const thumb = sidebarThumbGeometry(track, track.rows);
    if (!thumb) return;
    const travel = track.rows - thumb.size;
    const start = Math.max(0, Math.min(pointerY - track.screenTop - dragOffset, travel));
    track.scrollTo(travel > 0 ? Math.round((start / travel) * (track.content - track.viewport)) : 0);
  }

  return { cancel, drag, mouseDown, mouseUp };
}

/**
 * Routes the pointer events to the column until the button is released. The
 * renderer method is not part of the public surface: without it the drag still
 * works, as long as the pointer stays over the column.
 * Shared with the drag of the composer frame (composer-mouse-resize).
 */
export function capturePointer(column: Renderable): void {
  const renderer = column.ctx as Renderable["ctx"] & {
    setCapturedRenderable?: (renderable: Renderable) => void;
  };
  renderer.setCapturedRenderable?.(column);
}

/**
 * The track is the viewport of the scroll box: where it is on screen and how
 * many rows it shows. The column is only the place the thumb lives in.
 */
function scrollTrack(): ThumbTrack | undefined {
  const box = scroller;
  if (!box || box.isDestroyed) return undefined;
  return {
    content: box.scrollHeight,
    rows: box.viewport.height,
    screenTop: box.viewport.y,
    scrollTop: box.scrollTop,
    viewport: box.viewport.height,
    scrollTo: (scrollTop) => {
      box.scrollTop = scrollTop;
    },
  };
}

const DEFAULT_THUMB_COLOR = "#9a9ea3";
const parsedColors = new Map<string, RGBA>();

/** A color of the theme: it is read on every render and parsed once per value. */
export function scrollbarColor(source: ColorInput): RGBA {
  if (typeof source !== "string") return parseColor(source);
  let color = parsedColors.get(source);
  if (!color) {
    color = parseColor(source);
    parsedColors.set(source, color);
  }
  return color;
}
