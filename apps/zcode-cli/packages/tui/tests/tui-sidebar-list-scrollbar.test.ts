import assert from "node:assert/strict";
import test from "node:test";
import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import { BoxRenderable, parseColor } from "@mbears/opentui-core";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import { AppShell } from "../src/app-components.js";
import type { ChildSessionsController } from "../src/app-session-children.js";
import type { SidebarState } from "../src/app-model.js";
import { Sidebar } from "../src/app-sidebar.js";
import { sidebarThumbGeometry } from "../src/app-sidebar-scrollbar.js";
import { SIDEBAR_WIDTH } from "../src/app-sidebar-layout.js";
import type { SubagentsController } from "../src/app-subagents.js";
import { BUILTIN_TUI_THEMES, setActiveTuiThemeMode } from "../src/theme/index.js";

// Local patch (approval-scrollbar): the subagents and the sessions the session created are lists
// inside the sidebar, scroll boxes of their own. As soon as a list did not fit its rows - a
// short terminal, many rows - its stock slider drew a dark track (#252527) with a thumb of
// block glyphs over the light sidebar: a black bar beside the rows. The lists draw their thumb
// the way the sidebar and the transcript do now: the track in the color of the panel, the thumb
// with filled cells in the color of the muted text.
//
// Local patch (list-thumb-cut-top): a list cut by the top edge of the sidebar - the big
// scrollbar near its end - kept the stock glyphs of its slider in the rows still on screen:
// the slider starts above the screen there, and the fill of the buffer draws nothing from a
// rectangle that starts off the screen. The fills cut the rectangle to the screen first.

type View = Awaited<ReturnType<typeof testRender>>;
type Span = { bg?: { buffer: Record<string, number> }; text: string; width?: number };
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

const WIDTH = 120;
const HEIGHT = 40;
const DOCKED = { overlay: false, reservedWidth: SIDEBAR_WIDTH, visible: true, wide: true };
const BLOCK_GLYPHS = /[\u2580\u2584\u2588\u2590\u258c]/;
// The height the two lists give themselves in a terminal of HEIGHT rows.
const LIST_ROWS = HEIGHT - 22;

const STATE: SidebarState = {
  busy: false,
  contextUsage: {},
  draft: "",
  lastEvent: "idle",
  messageCount: 0,
  mcpStatus: { loading: false, servers: {} },
  mode: "build",
  model: "glm-5.3",
  modifiedFiles: [],
  networkRequests: [],
  status: "Ready.",
  statusDetails: [],
  thoughtLevel: "medium",
  todos: [],
};

test("a list of the subagents that does not fit draws a thumb over no dark track", async () => {
  const screen = await showSidebar({ subagents: subagentsOf(10) });
  try {
    const list = screen.list("subagent-directory");
    // Twenty rows of items in eighteen: the list scrolls, and its slider shows itself.
    assert.equal(list.viewport.height, LIST_ROWS);
    assert.equal(list.scrollHeight, 20);
    assert.equal(list.verticalScrollBar.visible, true);
    assert.deepEqual(screen.thumb("subagent-directory"), {
      size: Math.round((LIST_ROWS * LIST_ROWS) / 20),
      start: 0,
    });
    // Background color only, in the colors of the sidebar: no glyph of the font.
    assert.deepEqual([...screen.sliderCharacters("subagent-directory")], [" "]);
    assert.ok(
      ![...screen.sliderCharacters("subagent-directory")].some((glyph) => BLOCK_GLYPHS.test(glyph)),
    );
    assert.equal(screen.thumbColor("subagent-directory"), colorOf("textMuted"));
    // The track is the panel: the stock one was #252527, a black bar on a light theme.
    assert.equal(screen.trackColor("subagent-directory"), colorOf("backgroundElement"));
    assert.notEqual(screen.trackColor("subagent-directory"), "25,25,27");
  } finally {
    await screen.close();
  }
});

test("the thumb of a list follows its colors to the theme of the moment", async () => {
  const screen = await showSidebar({ subagents: subagentsOf(10) });
  try {
    assert.equal(screen.thumbColor("subagent-directory"), colorOf("textMuted"));
    assert.equal(screen.trackColor("subagent-directory"), colorOf("backgroundElement"));
    await screen.theme("light");
    assert.equal(screen.thumbColor("subagent-directory"), colorOf("textMuted"));
    assert.equal(screen.trackColor("subagent-directory"), colorOf("backgroundElement"));
    assert.notEqual(colorOf("textMuted", "dark"), colorOf("textMuted", "light"));
  } finally {
    await screen.close();
  }
});

test("the thumb of a list is dragged, a press beside it jumps there, and the wheel over it turns the list alone", async () => {
  const screen = await showSidebar({ subagents: subagentsOf(10) });
  try {
    const { x, y } = screen.slider("subagent-directory");
    const last = 20 - LIST_ROWS;

    // Below the thumb: the list goes to its end.
    await screen.click(x, y + LIST_ROWS - 1);
    assert.equal(screen.list("subagent-directory").scrollTop, last);

    // On the thumb, up to the top: the list comes back.
    await screen.drag(x, y + LIST_ROWS - 2, y);
    assert.equal(screen.list("subagent-directory").scrollTop, 0);
    assert.equal(screen.view.renderer.hasSelection, false);

    // A turn of the wheel over the slider turns the list by a row, as anywhere over it, and
    // nothing else: the sidebar behind it stays where it was.
    await screen.wheel(x, y + 4, "down");
    assert.ok(screen.list("subagent-directory").scrollTop > 0);
    assert.equal(screen.list("sidebar-scroll").scrollTop, 0);
  } finally {
    await screen.close();
  }
});

test("a list that fits shows no slider at all", async () => {
  const screen = await showSidebar({ subagents: subagentsOf(2) });
  try {
    const list = screen.list("subagent-directory");
    assert.equal(list.scrollHeight, 4);
    assert.equal(list.verticalScrollBar.visible, false);
    // The rows have the whole width of the list: no column is held for a slider.
    assert.equal(list.viewport.width, list.width);
  } finally {
    await screen.close();
  }
});

test("the list of the sessions the session created draws the same thumb", async () => {
  const screen = await showSidebar({ subagents: { ...subagentsOf(0), sessions: sessionsOf(12) } });
  try {
    const list = screen.list("sessions-list");
    // Twenty-four rows of sessions in eighteen.
    assert.equal(list.viewport.height, LIST_ROWS);
    assert.equal(list.scrollHeight, 24);
    assert.equal(list.verticalScrollBar.visible, true);
    assert.deepEqual(screen.thumb("sessions-list"), {
      size: Math.round((LIST_ROWS * LIST_ROWS) / 24),
      start: 0,
    });
    assert.deepEqual([...screen.sliderCharacters("sessions-list")], [" "]);
    assert.equal(screen.thumbColor("sessions-list"), colorOf("textMuted"));
    assert.equal(screen.trackColor("sessions-list"), colorOf("backgroundElement"));

    const { x, y } = screen.slider("sessions-list");
    await screen.click(x, y + LIST_ROWS - 1);
    assert.equal(list.scrollTop, 24 - LIST_ROWS);
  } finally {
    await screen.close();
  }
});

test("a list cut by the top edge of the sidebar keeps its thumb and shows no stock glyph", async () => {
  // Twenty rows of sessions in eighteen: at its end the thumb starts in the third row of the
  // slider, and the stock thumb lies in its last six - the shape of the user's window, where
  // the list had seven rows.
  const sessionRows = 20;
  const screen = await showSidebar({
    subagents: { ...subagentsOf(0), sessions: sessionsOf(sessionRows / 2) },
  });
  try {
    const sidebar = screen.list("sidebar-scroll");
    const list = screen.list("sessions-list");
    // The list at its end: the stock thumb sits in the last rows of the slider there.
    await act(async () => {
      list.scrollTop = list.scrollHeight;
      await settle();
    });
    // The sections below the list are short in this window: a blank block at the end of the
    // content gives the sidebar room to scroll the list under its top edge.
    await act(async () => {
      sidebar.content.add(
        new BoxRenderable(screen.view.renderer, {
          height: sidebar.viewport.height,
          width: SIDEBAR_WIDTH,
        }),
      );
      await settle();
    });
    await screen.paint();
    const top = list.y;
    const slider = list.verticalScrollBar.slider;
    assert.equal(list.scrollTop, sessionRows - LIST_ROWS);
    for (const cut of [3, 4, 5]) {
      await act(async () => {
        sidebar.scrollTop = top + cut;
        await settle();
      });
      await screen.paint();
      assert.equal(slider.y, -cut);
      assert.equal(list.scrollTop, sessionRows - LIST_ROWS);
      // The rows of the thumb on screen are the thumb, the other rows of the column the panel.
      const thumb = sidebarThumbGeometry(
        { content: list.scrollHeight, scrollTop: list.scrollTop, viewport: list.viewport.height },
        slider.height,
      );
      assert.ok(thumb);
      const thumbTop = slider.y + thumb.start;
      const rows = Array.from({ length: slider.height }, (_, index) => slider.y + index).filter(
        (y) => y >= sidebar.viewport.y,
      );
      assert.ok(rows.length >= 2);
      for (const y of rows) {
        const token: "textMuted" | "backgroundElement" =
          y >= thumbTop && y < thumbTop + thumb.size ? "textMuted" : "backgroundElement";
        assert.equal(
          screen.cellColor(slider.x, y),
          colorOf(token),
          `row ${y}, the list cut by ${cut}`,
        );
      }
      // The stock glyphs are written cell by cell and survive the cut: they are covered.
      assert.ok(
        ![...screen.sliderCharacters("sessions-list")].some((glyph) => BLOCK_GLYPHS.test(glyph)),
      );
    }
  } finally {
    await screen.close();
  }
});

function subagentsOf(count: number): SubagentsController {
  const running = Array.from({ length: count }, (_, index) => ({
    childSessionId: `child-${index}`,
    title: `Worker ${index + 1}`,
    subagentType: "general",
    status: "running",
  }));
  return {
    directory: {
      revision: 1,
      childSessionIds: running.map((item) => item.childSessionId),
      running,
      ended: { total: 0, items: [] },
    },
  } as unknown as SubagentsController;
}

function sessionsOf(count: number): ChildSessionsController {
  return {
    back: () => undefined,
    error: undefined,
    items: Array.from({ length: count }, (_, index) => ({
      live: false,
      sessionId: `session-${index}`,
      state: "completed",
      title: `Session ${index + 1}`,
      updatedAt: Date.now(),
    })),
    loading: false,
    open: () => undefined,
    selected: undefined,
    transcript: undefined,
    transcriptError: undefined,
  } as unknown as ChildSessionsController;
}

function SidebarView({
  subagents,
}: {
  subagents: SubagentsController & { sessions?: ChildSessionsController };
}): React.ReactElement {
  return React.createElement(AppShell, {
    sidebar: React.createElement(Sidebar, {
      ...STATE,
      copy: getZCodeCopy("en-US").tui,
      subagents,
      workspaceDirectory: "E:\\LSF",
    }),
    sidebarLayout: DOCKED,
    children: null,
  });
}

type ListId = "sessions-list" | "subagent-directory";

async function showSidebar(options: {
  subagents: SubagentsController & { sessions?: ChildSessionsController };
}): Promise<{
  cellColor: (x: number, y: number) => string;
  click: (x: number, y: number) => Promise<void>;
  close: () => Promise<void>;
  drag: (x: number, fromY: number, toY: number) => Promise<void>;
  list: (id: string) => ScrollBoxRenderable;
  paint: () => Promise<void>;
  slider: (id: ListId) => { x: number; y: number };
  sliderCharacters: (id: ListId) => Set<string>;
  theme: (mode: "dark" | "light") => Promise<void>;
  thumb: (id: ListId) => { size: number; start: number } | null;
  thumbColor: (id: ListId) => string;
  trackColor: (id: ListId) => string;
  view: View;
  wheel: (x: number, y: number, direction: "down" | "up") => Promise<void>;
}> {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  let view: View | undefined;
  await act(async () => {
    view = await testRender(React.createElement(SidebarView, { subagents: options.subagents }), {
      height: HEIGHT,
      width: WIDTH,
    });
    await view.flush();
  });
  if (!view) throw new Error("The sidebar was not rendered.");
  const paint = async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      await act(async () => {
        await settle();
        await view?.renderOnce();
      });
    }
  };
  await paint();
  const sliderMaybe = (id: ListId) => screen.list(id).verticalScrollBar.slider;
  // The background color of a cell of the frame, as OpenTUI parsed it.
  const cellColor = (x: number, y: number): string => {
    const lines = (view?.captureSpans() as unknown as { lines: Array<{ spans: Span[] }> }).lines;
    let start = 0;
    for (const span of lines[y]?.spans ?? []) {
      const end = start + (span.width ?? [...span.text].length);
      if (x >= start && x < end) {
        const cell = span.bg?.buffer;
        return cell ? ["0", "1", "2"].map((part) => cell[part].toString(16)).join(",") : "";
      }
      start = end;
    }
    return "";
  };
  const thumbRows = (id: ListId) => {
    const slider = sliderMaybe(id);
    if (!slider) return [];
    return Array.from({ length: slider.height }, (_, index) => slider.y + index).filter(
      (y) => cellColor(slider.x, y) === colorOf("textMuted"),
    );
  };
  const trackRows = (id: ListId) => {
    const slider = sliderMaybe(id);
    if (!slider) return [];
    return Array.from({ length: slider.height }, (_, index) => slider.y + index).filter(
      (y) => cellColor(slider.x, y) !== colorOf("textMuted"),
    );
  };
  const screen = {
    cellColor,
    click: async (x: number, y: number) => {
      await act(async () => {
        await view?.mockMouse.click(x, y);
        await settle();
      });
      await paint();
    },
    close: async () => {
      await act(async () => {
        view?.renderer.destroy();
      });
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      setActiveTuiThemeMode("dark");
      themeMode = "dark";
    },
    drag: async (x: number, fromY: number, toY: number) => {
      await act(async () => {
        await view?.mockMouse.pressDown(x, fromY);
        await settle();
      });
      await act(async () => {
        await view?.mockMouse.moveTo(x, toY);
        await settle();
      });
      await act(async () => {
        await view?.mockMouse.release(x, toY);
        await settle();
      });
      await paint();
    },
    list: (id: string) => {
      const box = view?.renderer.root.findDescendantById(id) as ScrollBoxRenderable | undefined;
      assert.ok(box, `the list ${id}`);
      return box;
    },
    paint,
    slider: (id: ListId) => {
      const slider = sliderMaybe(id);
      assert.ok(slider, `the slider of ${id}`);
      return { x: slider.x, y: slider.y };
    },
    sliderCharacters: (id: ListId) => {
      const slider = sliderMaybe(id);
      if (!slider) return new Set<string>();
      // The rows on screen: the slider may start above them.
      const first = Math.max(0, slider.y);
      return new Set(
        (view?.captureCharFrame().split("\n") ?? [])
          .slice(first, slider.y + slider.height)
          .filter((line) => line.length > slider.x)
          .map((line) => line.charAt(slider.x)),
      );
    },
    theme: async (mode: "dark" | "light") => {
      await act(async () => {
        setActiveTuiThemeMode(mode);
        themeMode = mode;
        await settle();
      });
      await paint();
    },
    thumb: (id: ListId) => {
      const rows = thumbRows(id);
      if (rows.length === 0) return null;
      const slider = sliderMaybe(id);
      assert.ok(slider);
      assert.deepEqual(
        rows,
        rows.map((_, index) => rows[0] + index),
        "the thumb is one run of rows",
      );
      return { size: rows.length, start: rows[0] - slider.y };
    },
    thumbColor: (id: ListId) => {
      const row = thumbRows(id)[0];
      assert.notEqual(row, undefined, "a row of the thumb");
      return cellColor(sliderMaybe(id)!.x, row);
    },
    trackColor: (id: ListId) => {
      const row = trackRows(id)[0];
      assert.notEqual(row, undefined, "a row of the track");
      return cellColor(sliderMaybe(id)!.x, row);
    },
    view,
    wheel: async (x: number, y: number, direction: "down" | "up") => {
      await act(async () => {
        await view?.mockMouse.scroll(x, y, direction);
        await settle();
      });
      await paint();
    },
  };
  return screen;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

let themeMode: "dark" | "light" = "dark";

// The frame keeps the colors as OpenTUI parsed them.
function colorOf(
  token: "textMuted" | "backgroundElement",
  mode: "dark" | "light" = themeMode,
): string {
  const [red, green, blue] = parseColor(BUILTIN_TUI_THEMES[mode][token]).toInts();
  return [red, green, blue].map((part) => part.toString(16)).join(",");
}
