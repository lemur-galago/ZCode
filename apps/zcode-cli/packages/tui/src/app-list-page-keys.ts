import {
  CliRenderEvents,
  Renderable,
  type CliRenderer,
  type CliRendererRawMouseEvent,
  type KeyEvent,
  type ScrollBoxRenderable,
} from "@mbears/opentui-core";
import { useEffect } from "react";

// Local patch (list-page-keys): the page keys of the lists of the sidebar.
//
// PgUp/PgDn and Ctrl+Home/Ctrl+End used to scroll the transcript only (the patch of the page
// keys of the transcript). The lists of the sidebar - the subagents, the sessions the session
// created - got the wheel and the thumb of their own (approval-scrollbar), but not the keys:
// over a list that did not fit its rows they turned the transcript behind it (the user,
// 20.12.2026: "only page up and page down do not work"). The rule is the one of the wheel,
// the user's choice of that day: the list under the pointer takes the keys. With the pointer
// elsewhere, or over a list that fits its rows, they stay with the transcript.
//
// The pointer is followed by the raw mouse events of the renderer, and the hit grid is read
// at the key. The "over" and "out" of OpenTUI would not do: it sends them on a move of the
// pointer only, and a turn of the wheel over a list leaves no trace of the pointer there.

/** The scroll boxes of the lists of the sidebar that may take the page keys. */
const lists = new WeakSet<object>();
/** Where the pointer was last seen; nothing until the first mouse event of the renderer. */
let pointer: { x: number; y: number } | undefined;

/**
 * The ref of a list of the sidebar, beside the one that draws its thumb: from now the list
 * may take the page keys.
 */
export function trackSidebarListPageKeys(box: ScrollBoxRenderable | null): void {
  if (box) lists.add(box);
}

/** Follows the pointer for the lists; the listener lives as long as the one that asks. */
export function useSidebarListPointer(renderer: CliRenderer): void {
  useEffect(() => {
    const follow = (event: CliRendererRawMouseEvent): void => {
      pointer = { x: event.input.x, y: event.input.y };
    };
    renderer.on(CliRenderEvents.RAW_MOUSE, follow);
    return () => {
      renderer.off(CliRenderEvents.RAW_MOUSE, follow);
      pointer = undefined;
    };
  }, [renderer]);
}

/** A page up or down, and the start or the end with Ctrl: the keys that scroll. */
export function isPageScrollKey(key: KeyEvent): boolean {
  return (
    key.name === "pageup" ||
    key.name === "pagedown" ||
    ((key.name === "home" || key.name === "end") && key.ctrl)
  );
}

type PageScrollBox = Pick<
  ScrollBoxRenderable,
  "isDestroyed" | "scrollBy" | "scrollHeight" | "scrollTop" | "viewport"
>;

/**
 * The list of the sidebar under the pointer, when it is one that has rows outside its
 * window. A list that fits its rows, or no pointer yet, gives nothing: the keys go on.
 */
export function sidebarListUnderPointer(renderer: CliRenderer): PageScrollBox | undefined {
  if (!pointer) return undefined;
  let node: Renderable | undefined = Renderable.renderablesByNumber.get(
    renderer.hitTest(pointer.x, pointer.y),
  );
  while (node) {
    if (lists.has(node)) {
      const list = node as unknown as PageScrollBox;
      return list.isDestroyed || list.scrollHeight <= list.viewport.height ? undefined : list;
    }
    node = node.parent ?? undefined;
  }
  return undefined;
}

/**
 * Gives a page key to the list of the sidebar under the pointer: a page up or down, and
 * Ctrl+Home/Ctrl+End to the start and the end of the list, as the transcript takes them.
 * True when the key was taken; false leaves it to the transcript, as before the patch.
 */
export function pageScrollListUnderPointer(renderer: CliRenderer, key: KeyEvent): boolean {
  if (!isPageScrollKey(key)) return false;
  const list = sidebarListUnderPointer(renderer);
  if (!list) return false;
  if (key.name === "pageup") list.scrollBy(-1, "viewport");
  else if (key.name === "pagedown") list.scrollBy(1, "viewport");
  else if (key.name === "home") list.scrollTop = 0;
  else list.scrollTop = list.scrollHeight;
  return true;
}
