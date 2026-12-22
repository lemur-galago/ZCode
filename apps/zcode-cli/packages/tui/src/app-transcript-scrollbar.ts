import { type ColorInput, type ScrollBoxRenderable } from "@mbears/opentui-core";
// Local patch (list-page-keys): the same lists take the page keys under the pointer.
import { trackSidebarListPageKeys } from "./app-list-page-keys.js";
import { palette } from "./app-model.js";
import {
  createThumbDrag,
  fillOnScreen,
  scrollbarColor,
  sidebarThumbGeometry,
  type ThumbTrack,
} from "./app-sidebar-scrollbar.js";

// Local patch (transcript-scrollbar): the transcript draws the scrollbar of its
// scroll box itself, like the sidebar does. The stock parts stay for what they
// do well - the column that shows and hides itself with the content, the
// arrows that scroll by half a viewport - but their look is fixed for a dark
// theme: a #252527 track, white arrows (invisible on the light theme) and a
// thumb of block glyphs, which the user's font renders as small squares with
// gaps ("beads"). The stock thumb is also sized from a viewport that it clamps
// to the scroll range while that range is still small, so a transcript that
// starts empty keeps a thumb of one cell. The thumb here is drawn with filled
// rows, in the colors of the theme, from the real scroll state at draw time.

const ARROW_CHARACTERS = { down: "▼", left: "◀", right: "▶", up: "▲" } as const;

/**
 * Local patch (terminal-queue-fit): the colors of a thumb drawn by
 * trackScrollThumb, read at every drawing: the palette follows the theme of
 * the moment.
 */
export type ScrollThumbColors = { background: () => ColorInput; thumb: () => ColorInput };

/**
 * Ref of the scroll box of the transcript. Each part of its scrollbar draws
 * itself once more after its stock drawing of the frame, and the slider takes
 * the drag of the thumb drawn here.
 */
export function trackTranscriptScroller(box: ScrollBoxRenderable | null): void {
  trackScrollThumb(box, { background: () => palette.background, thumb: () => palette.muted });
  scrollOncePerArrowClick(box);
}

/**
 * Local patch (approval-scrollbar): a list inside the sidebar - the subagents, the sessions the
 * session created - is a scroll box of its own. Its stock slider drew a dark track with a thumb
 * of block glyphs over the light sidebar as soon as the list did not fit its rows. The list
 * draws its thumb the way the transcript does, in the colors of the sidebar: the track takes
 * the color of the panel and disappears into it, the thumb the one of the muted text. One ref
 * for every list: the drag is a state of each slider.
 */
export function trackSidebarListScroller(box: ScrollBoxRenderable | null): void {
  trackScrollThumb(box, { background: () => palette.panelAlt, thumb: () => palette.muted });
  // Local patch (list-page-keys): the list may take the page keys while the pointer is over it.
  trackSidebarListPageKeys(box);
}

/**
 * Local patch (transcript-arrows): a click on an arrow of the transcript's
 * scroll bar scrolls by half a viewport once. The stock arrow goes on scrolling
 * while the button is held, and stops only when the button comes up over that
 * same arrow. An arrow is one cell: when the pointer drifts off it before the
 * release, the release goes to another element and the repeat runs for as long
 * as the scroll box lives. The transcript was then pulled back to its end every
 * 200 ms, whatever the wheel did.
 */
function scrollOncePerArrowClick(box: ScrollBoxRenderable | null): void {
  if (!box || box.isDestroyed) return;
  const { endArrow, startArrow } = box.verticalScrollBar;
  for (const [arrow, direction] of [
    [startArrow, -1],
    [endArrow, 1],
  ] as const) {
    arrow.onMouseDown = (event) => {
      event.stopPropagation();
      event.preventDefault();
      box.verticalScrollBar.scrollBy(0.5 * direction, "viewport");
    };
    arrow.onMouseUp = (event) => {
      event.stopPropagation();
    };
  }
}

/**
 * Local patch (terminal-queue-fit): the drawing of the transcript's thumb for
 * any scroll box, in the colors given: the window of the queue panel has the
 * ones of its panel. One call per scroll box.
 *
 * Local patch (list-thumb-cut-top): the fills go through fillOnScreen. The
 * slider of a list starts above the screen as soon as the top edge of the
 * sidebar cuts the list, and from there the fill of the buffer drew nothing:
 * the track and the thumb were gone, and the stock glyphs stayed.
 */
export function trackScrollThumb(
  box: ScrollBoxRenderable | null,
  colors: ScrollThumbColors,
): void {
  if (!box || box.isDestroyed) return;
  const { endArrow, slider, startArrow } = box.verticalScrollBar;
  // The track is the slider between the two arrows: where it is on screen and
  // how many rows it has, read at call time.
  const track = (): ThumbTrack | undefined => {
    if (box.isDestroyed) return undefined;
    return {
      content: box.scrollHeight,
      rows: slider.height,
      screenTop: slider.y,
      scrollTop: box.scrollTop,
      viewport: box.viewport.height,
      scrollTo: (scrollTop) => {
        box.scrollTop = scrollTop;
      },
    };
  };

  slider.renderAfter = (buffer) => {
    // The stock track and its glyphs are already there: these rows cover them.
    const background = scrollbarColor(colors.background());
    fillOnScreen(buffer, slider.x, slider.y, slider.width, slider.height, background);
    const current = track();
    const thumb = current && sidebarThumbGeometry(current, current.rows);
    if (current && thumb) {
      fillOnScreen(
        buffer,
        slider.x,
        current.screenTop + thumb.start,
        slider.width,
        thumb.size,
        scrollbarColor(colors.thumb()),
      );
    }
  };
  for (const arrow of [startArrow, endArrow]) {
    arrow.renderAfter = (buffer) => {
      // The stock arrow is white whatever the theme: it is drawn again.
      const background = scrollbarColor(colors.background());
      fillOnScreen(buffer, arrow.x, arrow.y, arrow.width, arrow.height, background);
      buffer.drawText(ARROW_CHARACTERS[arrow.direction], arrow.x, arrow.y, scrollbarColor(colors.thumb()), background);
    };
  }

  // The stock drag follows the stock thumb, which sits elsewhere than this one.
  const drag = createThumbDrag(track);
  slider.onMouseDown = drag.mouseDown;
  slider.onMouseDrag = drag.drag;
  slider.onMouseUp = drag.mouseUp;
  slider.onMouseMove = drag.cancel;
}
