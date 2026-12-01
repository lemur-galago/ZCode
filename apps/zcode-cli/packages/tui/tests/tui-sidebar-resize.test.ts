// Local patch (sidebar-mouse-resize): the left edge of the sidebar is a drag
// handle, and the width it is dragged to is kept between runs next to the
// size of the composer.
import assert from "node:assert/strict";
import test from "node:test";
import { Renderable } from "@mbears/opentui-core";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import type { McpServerStatus, UiThemeMode } from "@zcode/contracts";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import { actionPanelContentWidthForTerminal, AppShell } from "../src/app-components.js";
import type { SidebarState } from "../src/app-model.js";
import { Sidebar } from "../src/app-sidebar.js";
import { useSidebarFold } from "../src/app-sidebar-fold.js";
import {
  DEFAULT_SIDEBAR_STATE,
  fitSidebarWidth,
  SIDEBAR_CONTENT_WIDTH,
  SIDEBAR_DOCKED_MAIN_RESERVE_COLUMNS,
  SIDEBAR_WIDTH,
  sidebarContentWidth,
  sidebarLayoutForTerminal,
  sidebarWidthLimits,
  storedSidebarWidth,
  toggleSidebarState,
  useSidebarController,
  type SidebarController,
} from "../src/app-sidebar-layout.js";
import {
  createSidebarEdgeDrag,
  draggedSidebarWidth,
  keepSidebarWidth,
  SIDEBAR_EDGE_ID,
  type SidebarEdge,
} from "../src/app-sidebar-resize.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions, TuiWriteLayout } from "../src/types.js";

type View = Awaited<ReturnType<typeof testRender>>;
type TestNode = {
  id?: string;
  isDestroyed: boolean;
  parent?: TestNode;
  x: number;
  y: number;
  width: number;
  height: number;
};
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

const LONG_SERVER_NAME = "plugin:pdf-with-a-long-name";
const LONG_FILE_PATH = "src/very/long/path/to/some/deeply/nested/file.ts";
const LONG_TODO = "A todo task with a rather long text for the sidebar";

// The width of the main area's box in a terminal `terminalWidth` columns wide
// with a docked sidebar `sidebarWidth` columns wide: the rest, minus the
// column between the two.
function mainBoxWidth(terminalWidth: number, sidebarWidth: number): number {
  return terminalWidth - sidebarWidth - 1;
}

test("the edge goes left as far as the terminal allows and never right of the stock width", () => {
  // Docked: the main area keeps its minimum, with the columns around them.
  assert.deepEqual(sidebarWidthLimits(140, false), { max: 97, min: 42 });
  assert.deepEqual(sidebarWidthLimits(121, false), { max: 78, min: 42 });
  assert.deepEqual(sidebarWidthLimits(80, false), { max: 42, min: 42 });
  assert.deepEqual(sidebarWidthLimits(140.9, false), { max: 97, min: 42 });
  // In the narrow overlay the sidebar may take the whole terminal ...
  assert.deepEqual(sidebarWidthLimits(56, true), { max: 56, min: 42 });
  // ... but a terminal narrower than the stock width does not shrink it.
  assert.deepEqual(sidebarWidthLimits(30, true), { max: 42, min: 42 });

  // The widest docked sidebar leaves the main area exactly the minimum that
  // app-components.tsx gives it: what the formula for the action panels
  // computes for the main area there is its floor, and one column more of
  // sidebar would be below it.
  const mainMinimum = actionPanelContentWidthForTerminal(10, 0) + 4;
  assert.equal(mainMinimum, 40);
  assert.equal(SIDEBAR_DOCKED_MAIN_RESERVE_COLUMNS, 43);
  for (const terminalWidth of [121, 140, 200]) {
    const { max } = sidebarWidthLimits(terminalWidth, false);
    assert.equal(mainBoxWidth(terminalWidth, max) - 2, mainMinimum);
    assert.equal(actionPanelContentWidthForTerminal(terminalWidth, max), mainMinimum - 4);
    assert.ok(mainBoxWidth(terminalWidth, max + 1) - 2 < mainMinimum);
  }
});

test("the stock width until dragged; the dragged one as far as the terminal allows", () => {
  const wide = { max: 97, min: 42 };
  assert.equal(fitSidebarWidth(undefined, wide), SIDEBAR_WIDTH);
  assert.equal(fitSidebarWidth(42, wide), 42);
  assert.equal(fitSidebarWidth(70, wide), 70);
  assert.equal(fitSidebarWidth(140, wide), 97);
  // A terminal too narrow for the dragged width narrows what is drawn.
  assert.equal(fitSidebarWidth(70, sidebarWidthLimits(100, true)), 70);
  assert.equal(fitSidebarWidth(70, sidebarWidthLimits(121, false)), 70);
  assert.equal(fitSidebarWidth(90, sidebarWidthLimits(121, false)), 78);

  assert.equal(sidebarContentWidth(SIDEBAR_WIDTH), SIDEBAR_CONTENT_WIDTH);
  assert.equal(sidebarContentWidth(70), 68);
});

test("the layout reserves the dragged width when the sidebar is docked", () => {
  const dragged = { ...DEFAULT_SIDEBAR_STATE, width: 70 };
  assert.deepEqual(sidebarLayoutForTerminal(140, dragged), {
    overlay: false,
    reservedWidth: 70,
    visible: true,
    wide: true,
  });
  // A terminal too narrow for the dragged width narrows what is drawn.
  assert.equal(sidebarLayoutForTerminal(121, dragged).reservedWidth, 70);
  assert.equal(sidebarLayoutForTerminal(121, { ...dragged, width: 90 }).reservedWidth, 78);
  assert.equal(
    sidebarLayoutForTerminal(80, { ...dragged, narrowOverlayOpen: true }).reservedWidth,
    0,
  );

  // Hidden and shown again: the width stays with the sidebar.
  const hidden = toggleSidebarState(dragged, 140);
  assert.equal(hidden.width, 70);
  assert.equal(sidebarLayoutForTerminal(140, hidden).visible, false);
  const shown = toggleSidebarState(hidden, 140);
  assert.equal(shown.width, 70);
  assert.equal(sidebarLayoutForTerminal(140, shown).reservedWidth, 70);
});

test("a kept width is whole columns not below the stock one; anything else is nothing", () => {
  assert.equal(storedSidebarWidth(undefined), undefined);
  assert.equal(storedSidebarWidth(70), 70);
  assert.equal(storedSidebarWidth(70.9), 70);
  assert.equal(storedSidebarWidth(30), SIDEBAR_WIDTH);
  assert.equal(storedSidebarWidth(-3), SIDEBAR_WIDTH);
  assert.equal(storedSidebarWidth(Number.NaN), undefined);
  assert.equal(storedSidebarWidth("70" as unknown as number), undefined);
});

test("the edge follows the pointer between the limits", () => {
  const drag = { limits: { max: 97, min: 42 }, startX: 98, startWidth: 42 };
  // The sidebar is on the right: the pointer follows the edge it grabbed.
  assert.equal(draggedSidebarWidth(drag, 98), 42);
  assert.equal(draggedSidebarWidth(drag, 70), 70);
  assert.equal(draggedSidebarWidth(drag, 0), 97);
  assert.equal(draggedSidebarWidth(drag, -100), 97);
  // Right of the stock edge: the stock width, and no narrower.
  assert.equal(draggedSidebarWidth(drag, 110), 42);
  assert.equal(draggedSidebarWidth(drag, 140), 42);
});

type FakeEvent = Parameters<SidebarEdge["mouseDrag"]>[0];

function fakeEvent(
  x: number,
  options: { button?: number; modifiers?: { alt?: boolean; ctrl?: boolean; shift?: boolean } } = {},
): { event: FakeEvent; flags: () => { prevented: boolean; stopped: boolean } } {
  const flags = { prevented: false, stopped: false };
  return {
    event: {
      button: options.button ?? 0,
      modifiers: { alt: false, ctrl: false, shift: false, ...options.modifiers },
      preventDefault: () => {
        flags.prevented = true;
      },
      stopPropagation: () => {
        flags.stopped = true;
      },
      x,
    } as unknown as FakeEvent,
    flags: () => flags,
  };
}

test("only a plain left press on the edge starts the drag", () => {
  const captured: unknown[] = [];
  const handle = {
    ctx: { setCapturedRenderable: (renderable: unknown) => captured.push(renderable) },
  };
  const resized: number[] = [];
  let width = 42;
  const handlers = createSidebarEdgeDrag(
    () => ({ limits: { max: 97, min: 42 }, width }),
    (next) => resized.push(next),
  );
  const press = (x: number, options?: Parameters<typeof fakeEvent>[1]) => {
    const probe = fakeEvent(x, options);
    handlers.mouseDown.call(handle as unknown as Renderable, probe.event);
    return probe.flags();
  };
  const dragTo = (x: number, options?: Parameters<typeof fakeEvent>[1]) => {
    const probe = fakeEvent(x, options);
    handlers.mouseDrag(probe.event);
    return probe.flags();
  };

  // No drag yet: a move does nothing.
  dragTo(70);
  assert.deepEqual(resized, []);

  // Other buttons and modifier presses are not the handle.
  for (const options of [
    { button: 2 },
    { modifiers: { ctrl: true } },
    { modifiers: { shift: true } },
    { modifiers: { alt: true } },
  ]) {
    assert.deepEqual(press(98, options), { prevented: false, stopped: false });
  }
  for (let step = 0; step < 7; step += 1) dragTo(70);
  assert.deepEqual(resized, []);
  assert.deepEqual(captured, []);

  // The edge: the handle takes the pointer and follows it.
  assert.deepEqual(press(98), { prevented: true, stopped: true });
  assert.deepEqual(captured, [handle]);
  assert.deepEqual(dragTo(70), { prevented: true, stopped: true });
  dragTo(140);
  dragTo(-50);
  assert.deepEqual(resized, [70, 42, 97]);

  // A release ends the drag; the pointer may still be anywhere.
  handlers.mouseUp();
  dragTo(10);
  assert.deepEqual(resized, [70, 42, 97]);

  // A drag that lost its release ends when the pointer leaves the handle ...
  press(98);
  handlers.mouseOut();
  dragTo(10);
  assert.deepEqual(resized, [70, 42, 97]);
  // ... or at the next press on the edge, which starts another drag.
  press(98);
  press(98);
  handlers.mouseUp();
  dragTo(10);
  assert.deepEqual(resized, [70, 42, 97]);

  // Another button during the drag is not the drag.
  press(98);
  dragTo(70, { button: 1 });
  assert.deepEqual(resized, [70, 42, 97]);
  handlers.mouseUp();

  // A drag starts from the width the sidebar has now, wherever its edge is.
  width = 60;
  press(60);
  dragTo(50);
  assert.deepEqual(resized, [70, 42, 97, 70]);
  handlers.mouseUp();
});

test("a drag that moved the edge reports its width once, however it ends", () => {
  const handle = { ctx: {} };
  const ended: number[] = [];
  const handlers = createSidebarEdgeDrag(
    () => ({ limits: { max: 97, min: 42 }, width: 42 }),
    () => undefined,
    (width) => ended.push(width),
  );
  const press = (x: number) =>
    handlers.mouseDown.call(handle as unknown as Renderable, fakeEvent(x).event);
  const dragTo = (x: number) => handlers.mouseDrag(fakeEvent(x).event);

  // A press on the edge without a move is no drag.
  press(98);
  handlers.mouseUp();
  assert.deepEqual(ended, []);

  // Ended by the release: the width the edge stopped at.
  press(98);
  dragTo(70);
  dragTo(60);
  handlers.mouseUp();
  assert.deepEqual(ended, [80]);
  handlers.mouseOut();
  assert.deepEqual(ended, [80]);

  // Ended by the pointer leaving the handle.
  press(98);
  dragTo(80);
  handlers.mouseOut();
  assert.deepEqual(ended, [80, 60]);

  // A lost release: the next press ends the drag, once.
  press(98);
  dragTo(70);
  press(98);
  assert.deepEqual(ended, [80, 60, 70]);
  handlers.mouseUp();
  assert.deepEqual(ended, [80, 60, 70]);

  // A drag that came back to where it started kept the width it found.
  press(98);
  dragTo(70);
  dragTo(98);
  handlers.mouseUp();
  assert.deepEqual(ended, [80, 60, 70]);
});

test("the width is reported to the host, and a writer that fails is no trouble", async () => {
  const kept: unknown[] = [];
  keepSidebarWidth(undefined, 70);
  keepSidebarWidth((layout) => {
    kept.push(layout);
  }, 70);
  assert.deepEqual(kept, [{ sidebarWidth: 70 }]);
  keepSidebarWidth(() => {
    throw new Error("disk full");
  }, 71);
  await keepSidebarWidth(async () => {
    throw new Error("disk full");
  }, 72);
  await Promise.resolve();
  assert.deepEqual(kept, [{ sidebarWidth: 70 }]);
});

// The same composition as the view: the controller owns the width, the shell
// lays the sidebar and the main area out, the sidebar carries the handle.
let controller: SidebarController | undefined;

function SidebarView(props: {
  children?: React.ReactNode;
  initialSidebarWidth?: number;
  writeLayout?: TuiWriteLayout;
}): React.ReactElement {
  const sidebar = useSidebarController({
    initialSidebarWidth: props.initialSidebarWidth,
    writeLayout: props.writeLayout,
  });
  controller = sidebar;
  const fold = useSidebarFold();
  return React.createElement(
    AppShell,
    {
      sidebar: sidebar.layout.visible
        ? React.createElement(Sidebar, {
            ...sidebarState(),
            copy: getZCodeCopy("en-US").tui,
            edge: sidebar.edge,
            listExpansion: fold.listExpansion,
            onToggleList: fold.onToggleList,
            width: sidebar.width,
            workspaceDirectory: "/work",
          })
        : null,
      sidebarLayout: sidebar.layout,
    },
    props.children,
  );
}

const transcript = () =>
  React.createElement(
    "scrollbox",
    { id: "main-transcript", focused: false, style: { flexGrow: 1 } },
    React.createElement("text", { content: "x".repeat(100) }),
  );

async function show(options: {
  height: number;
  initialSidebarWidth?: number;
  width: number;
  writeLayout?: TuiWriteLayout;
}): Promise<{
  close: () => Promise<void>;
  controller: () => SidebarController;
  drag: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    modifiers?: { shift?: boolean },
  ) => Promise<void>;
  edge: () => { x: number; width: number } | undefined;
  hit: (x: number, y: number) => string | undefined;
  resize: (width: number, height: number) => Promise<void>;
  rows: () => string[];
  // The root of the sidebar: the parent of its scroll box.
  sidebar: () => { x: number; width: number };
  toggle: () => Promise<void>;
  transcriptWidth: () => number | undefined;
}> {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  let view: View | undefined;
  await act(async () => {
    view = await testRender(
      React.createElement(SidebarView, {
        children: transcript(),
        initialSidebarWidth: options.initialSidebarWidth,
        writeLayout: options.writeLayout,
      }),
      { height: options.height, width: options.width },
    );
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
  const node = (id: string): TestNode | undefined =>
    view?.renderer.root.findDescendantById(id) as unknown as TestNode | undefined;
  const geometry = (found: TestNode | undefined) =>
    found ? { x: found.x, width: found.width } : undefined;
  const mouse = async (run: () => Promise<void>) => {
    await act(async () => {
      await run();
      await settle();
    });
    await paint();
  };
  return {
    close: async () => {
      await act(async () => {
        view?.renderer.destroy();
      });
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    },
    controller: () => {
      assert.ok(controller, "The view rendered the controller.");
      return controller;
    },
    drag: (x0, y0, x1, y1, modifiers) =>
      mouse(() => view!.mockMouse.drag(x0, y0, x1, y1, 0, { delayMs: 0, modifiers })),
    edge: () => geometry(node(SIDEBAR_EDGE_ID)),
    hit: (x, y) => {
      const id = view!.renderer.hitTest(x, y);
      const found = id === undefined ? undefined : Renderable.renderablesByNumber.get(id);
      return (found as unknown as TestNode | undefined)?.id;
    },
    resize: async (width, height) => {
      await act(async () => {
        view!.resize(width, height);
        await settle();
      });
      await paint();
    },
    rows: () => view?.captureCharFrame().split("\n") ?? [],
    sidebar: () => {
      const root = node("sidebar-scroll")?.parent;
      assert.ok(root, "The sidebar is rendered.");
      return geometry(root)!;
    },
    toggle: () =>
      mouse(async () => {
        controller?.toggleSidebar();
      }),
    transcriptWidth: () => geometry(node("main-transcript"))?.width,
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the edge of a docked sidebar is dragged; the main area gives and takes the columns", async () => {
  const width = 140;
  const writes: unknown[] = [];
  const screen = await show({
    height: 30,
    width,
    writeLayout: (layout) => {
      writes.push(layout);
    },
  });
  try {
    // Stock: 42 columns flush right. The handle lies over the padding column
    // and the one outside the sidebar; the sections start right of it.
    assert.deepEqual(screen.sidebar(), { x: 98, width: 42 });
    assert.deepEqual(screen.edge(), { x: 97, width: 2 });
    assert.notEqual(screen.hit(96, 8), SIDEBAR_EDGE_ID, "the main area is not the edge");
    assert.equal(screen.hit(97, 8), SIDEBAR_EDGE_ID);
    assert.equal(screen.hit(98, 8), SIDEBAR_EDGE_ID);
    assert.notEqual(screen.hit(99, 8), SIDEBAR_EDGE_ID);
    assert.equal(screen.transcriptWidth(), mainBoxWidth(width, 42) - 2);
    assert.deepEqual(writes, []);
    // The rows are cut to the stock width.
    const stockRows = screen.rows();
    assert.ok(!stockRows.some((line) => line.includes(`${LONG_SERVER_NAME}-1`)));
    assert.ok(stockRows.some((line) => line.includes("plugin:pdf...")));
    assert.ok(!stockRows.some((line) => line.includes(LONG_FILE_PATH)));
    assert.ok(!stockRows.some((line) => line.includes(LONG_TODO)));

    // Pulled left: wider, the transcript narrower, and reported once.
    await screen.drag(98, 8, 70, 8);
    assert.deepEqual(screen.sidebar(), { x: 70, width: 70 });
    assert.deepEqual(screen.edge(), { x: 69, width: 2 });
    assert.equal(screen.transcriptWidth(), mainBoxWidth(width, 70) - 2);
    assert.deepEqual(writes, [{ sidebarWidth: 70 }]);
    const wideRows = screen.rows();
    assert.ok(wideRows.some((line) => line.includes(`${LONG_SERVER_NAME}-1`)));
    assert.ok(wideRows.some((line) => line.includes(LONG_FILE_PATH)));
    assert.ok(wideRows.some((line) => line.includes(LONG_TODO)));

    // The edge of the terminal: no further than the main area's minimum.
    await screen.drag(70, 8, 0, 8);
    assert.deepEqual(screen.sidebar(), { x: 43, width: 97 });
    assert.equal(screen.transcriptWidth(), mainBoxWidth(width, 97) - 2);
    assert.deepEqual(writes.at(-1), { sidebarWidth: 97 });

    // And back right, down to the stock width and no narrower.
    await screen.drag(43, 8, width - 1, 8);
    assert.deepEqual(screen.sidebar(), { x: 98, width: 42 });
    assert.deepEqual(writes, [{ sidebarWidth: 70 }, { sidebarWidth: 97 }, { sidebarWidth: 42 }]);
  } finally {
    await screen.close();
  }
});

test("the column beside the edge drags it too; the sections and a Shift press do not", async () => {
  const width = 140;
  const writes: unknown[] = [];
  const screen = await show({
    height: 30,
    width,
    writeLayout: (layout) => {
      writes.push(layout);
    },
  });
  try {
    // The column between the main area and the sidebar is part of the handle.
    await screen.drag(97, 8, 77, 8);
    assert.deepEqual(screen.sidebar(), { x: 78, width: 62 });
    assert.deepEqual(writes, [{ sidebarWidth: 62 }]);

    // A press on a row of a section, dragged: not a resize.
    await screen.drag(100, 2, 80, 2);
    assert.deepEqual(screen.sidebar(), { x: 78, width: 62 });

    // Shift is the selection of the terminal itself.
    await screen.drag(78, 8, 58, 8, { shift: true });
    assert.deepEqual(screen.sidebar(), { x: 78, width: 62 });

    // A press on the edge that does not move it keeps nothing.
    await screen.drag(78, 8, 78, 8);
    assert.deepEqual(screen.sidebar(), { x: 78, width: 62 });
    assert.deepEqual(writes, [{ sidebarWidth: 62 }]);
  } finally {
    await screen.close();
  }
});

test("in the narrow overlay the edge widens the sidebar over the main area", async () => {
  const width = 56;
  const writes: unknown[] = [];
  const screen = await show({
    height: 30,
    width,
    writeLayout: (layout) => {
      writes.push(layout);
    },
  });
  try {
    // Hidden until opened, as before the patch.
    assert.equal(screen.controller().layout.visible, false);

    await screen.toggle();
    assert.equal(screen.controller().layout.overlay, true);
    assert.deepEqual(screen.sidebar(), { x: 14, width: 42 });
    assert.deepEqual(screen.edge(), { x: 13, width: 2 });
    // The overlay reserves nothing of the main area.
    assert.equal(screen.transcriptWidth(), width - 2);

    await screen.drag(13, 8, 4, 8);
    assert.deepEqual(screen.sidebar(), { x: 5, width: 51 });
    assert.equal(screen.controller().layout.reservedWidth, 0);
    assert.equal(screen.transcriptWidth(), width - 2);
    assert.deepEqual(writes, [{ sidebarWidth: 51 }]);

    // Up to the whole terminal.
    await screen.drag(5, 8, 0, 8);
    assert.deepEqual(screen.sidebar(), { x: 0, width: width });
    assert.deepEqual(screen.edge(), { x: -1, width: 2 });

    // Closed and opened again: the width stays with the sidebar.
    await screen.toggle();
    assert.equal(screen.controller().layout.visible, false);
    await screen.toggle();
    assert.deepEqual(screen.sidebar(), { x: 0, width: width });
    assert.deepEqual(writes, [{ sidebarWidth: 51 }, { sidebarWidth: width }]);
  } finally {
    await screen.close();
  }
});

test("the sidebar starts at the width the host kept, as far as the terminal allows", async () => {
  const kept = await show({ height: 20, initialSidebarWidth: 70, width: 140 });
  try {
    assert.deepEqual(kept.sidebar(), { x: 70, width: 70 });
    assert.equal(kept.transcriptWidth(), mainBoxWidth(140, 70) - 2);
  } finally {
    await kept.close();
  }

  // Too wide for the terminal: the widest that leaves the main area its due.
  const clamped = await show({ height: 20, initialSidebarWidth: 90, width: 121 });
  try {
    assert.deepEqual(clamped.sidebar(), { x: 43, width: 78 });
  } finally {
    await clamped.close();
  }

  // Below the stock width: the stock width.
  const small = await show({ height: 20, initialSidebarWidth: 30, width: 140 });
  try {
    assert.deepEqual(small.sidebar(), { x: 98, width: 42 });
  } finally {
    await small.close();
  }
});

test("a narrower terminal narrows the sidebar for as long as it is narrow", async () => {
  const screen = await show({ height: 20, initialSidebarWidth: 90, width: 140 });
  try {
    assert.deepEqual(screen.sidebar(), { x: 50, width: 90 });

    await screen.resize(121, 20);
    assert.deepEqual(screen.sidebar(), { x: 43, width: 78 });

    // Narrow: the stock rule of the overlay applies, the width is kept.
    await screen.resize(100, 20);
    assert.equal(screen.controller().layout.visible, false);
    await screen.toggle();
    assert.deepEqual(screen.sidebar(), { x: 10, width: 90 });

    await screen.resize(140, 20);
    assert.equal(screen.controller().layout.visible, true);
    assert.deepEqual(screen.sidebar(), { x: 50, width: 90 });
  } finally {
    await screen.close();
  }
});

test("a sidebar without the handlers has no handle", async () => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  let view: View | undefined;
  await act(async () => {
    view = await testRender(
      React.createElement(
        AppShell,
        {
          sidebar: React.createElement(Sidebar, {
            ...sidebarState(),
            copy: getZCodeCopy("en-US").tui,
            width: 70,
            workspaceDirectory: "/work",
          }),
          sidebarLayout: { overlay: false, reservedWidth: 70, visible: true, wide: true },
        },
        transcript(),
      ),
      { height: 30, width: 140 },
    );
    await view.flush();
  });
  try {
    assert.equal(view?.renderer.root.findDescendantById(SIDEBAR_EDGE_ID), undefined);
    // The padding column is the sidebar itself, as before the patch.
    const id = view!.renderer.hitTest(70, 8);
    const found = Renderable.renderablesByNumber.get(id) as unknown as TestNode | undefined;
    assert.equal(found?.width, 70);
    assert.equal(found?.x, 70);
    // The width is the one it was given.
    assert.ok(
      view!
        .captureCharFrame()
        .split("\n")
        .some((line) => line.includes(LONG_FILE_PATH)),
    );
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
});

test("the running TUI starts from the kept width and reports a new one", async () => {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const width = 200;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 32,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  const writes: unknown[] = [];
  const options: TuiOptions = {
    initialSidebarWidth: 70,
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => ({ response: "ok" }),
    workspaceDirectory: "/test/workspace",
    writeClipboardText: async () => undefined,
    writeLayout: (layout) => {
      writes.push(layout);
    },
  };
  let outcome: Promise<number> | undefined;

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    const sidebar = () => {
      const scroller = terminal.renderer.root.findDescendantById("sidebar-scroll") as unknown as
        | TestNode
        | undefined;
      assert.ok(scroller?.parent, "The sidebar is rendered.");
      return { x: scroller.parent.x, width: scroller.parent.width };
    };

    // The first frame has the kept width: no flash of the stock sidebar.
    assert.deepEqual(sidebar(), { x: width - 70, width: 70 });
    assert.deepEqual(writes, []);

    // Pulled left, and reported.
    await act(async () => {
      await terminal.mockMouse.drag(width - 70, 8, width - 100, 8, 0, { delayMs: 0 });
    });
    await act(async () => {
      await terminal.renderOnce();
    });
    assert.deepEqual(sidebar(), { x: width - 100, width: 100 });
    assert.deepEqual(writes, [{ sidebarWidth: 100 }]);
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

function mcp(count: number): { loading: boolean; servers: Record<string, McpServerStatus> } {
  const entries: Record<string, McpServerStatus> = {};
  for (let index = 1; index <= count; index += 1) {
    entries[`${LONG_SERVER_NAME}-${index}`] = {
      status: "connected",
      toolCount: index,
      transport: "stdio",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
  }
  return { loading: false, servers: entries };
}

function sidebarState(): SidebarState {
  return {
    busy: false,
    contextUsage: {},
    draft: "",
    lastEvent: "idle",
    messageCount: 0,
    mcpStatus: mcp(3),
    mode: "build",
    model: "glm-5.3",
    modifiedFiles: [{ additions: 1, deletions: 2, filePath: LONG_FILE_PATH }],
    networkRequests: [],
    status: "Ready.",
    statusDetails: [],
    thoughtLevel: "medium",
    todos: [{ content: LONG_TODO, priority: "medium", status: "pending" }],
  } as SidebarState;
}
