import assert from "node:assert/strict";
import test from "node:test";
import { parseColor } from "@mbears/opentui-core";
import type { CliRenderer } from "@mbears/opentui-core";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { createRoot } from "@mbears/opentui-react";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import { inputPaneDragLimits, inputPaneMaxEditorRows } from "../src/app-input-pane.js";
import type { QueuedInput } from "../src/app-model.js";
import { palette } from "../src/app-model.js";
import {
  QUEUED_INPUT_LIST_ID,
  QueuedInputPanel,
  queuedInputListMaxRows,
  queuedInputPanelHeight,
  queuedInputReservedRows,
  queuedInputRows,
  useQueuedInputFold,
} from "../src/app-queued-inputs.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (terminal-queue-fit): with a long queue the frame of the
// composer and the status row under it were pushed off the screen. The window
// of the revealed list was capped at a fixed reserve of rows of the terminal
// (22), which did not know the size of the field - a field of five rows needs
// 24 with its frame, the status row and the transcript at its least - and a
// panel in addition (a suggestion list) was not in the rule at all. The cap is
// computed from the rows the rest of the column really takes; the frame of the
// composer leaves the panel its rows as well; and whatever else the column
// holds is cut from the window once a frame is laid out. The window of the
// list draws the thumb of its scrollbar, as the transcript does.

const h = React.createElement;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

type TestNode = {
  isDestroyed: boolean;
  height: number;
  id?: string;
  parent?: TestNode;
  y: number;
  constructor: { name: string };
};

function findNode(renderer: CliRenderer, name: string, id?: string): TestNode | undefined {
  const seen = new Set<TestNode>();
  const visit = (node: TestNode): TestNode | undefined => {
    if (seen.has(node) || node.isDestroyed) return undefined;
    seen.add(node);
    if (node.constructor.name === name && (id === undefined || node.id === id)) return node;
    const children = (node as unknown as { getChildren?: () => TestNode[] }).getChildren?.() ?? [];
    for (const child of children) {
      const found = visit(child);
      if (found) return found;
    }
    return undefined;
  };
  return visit((renderer as unknown as { root: TestNode }).root);
}

// The composer frame is the box that holds the textarea.
function frameGeometry(renderer: CliRenderer): { bottom: number; height: number; top: number } {
  const frame = findNode(renderer, "TextareaRenderable")?.parent;
  assert.ok(frame, "the composer frame is rendered");
  return { bottom: frame.y + frame.height, height: frame.height, top: frame.y };
}

test("the window of the revealed list takes what the column leaves, from the rows the rest really takes", () => {
  // The column of a terminal is two rows shorter than the terminal. Of what
  // is left, the panel around the list takes five (two borders, the hint, the
  // fold row, the margin), the frame of a stock field six, the status row one
  // and the transcript at its least nine.
  assert.equal(queuedInputListMaxRows(51), 28);
  assert.equal(queuedInputListMaxRows(30), 7);
  // A field dragged to five rows: the window gives up what the field took.
  assert.equal(queuedInputListMaxRows(51, 5), 25);
  assert.equal(queuedInputListMaxRows(51, 14), 16);
  // Never below one input with its button and its line, whatever the field.
  assert.equal(queuedInputListMaxRows(51, 40), 3);
  assert.equal(queuedInputListMaxRows(12), 3);
  // The panel: its height is the rows around the list and the list itself.
  assert.equal(queuedInputPanelHeight(18, true, 25, true), 2 + 1 + 25 + 1);
  assert.equal(queuedInputPanelHeight(2, true, 25, true), 2 + 1 + queuedInputRows(2, true));
  assert.equal(queuedInputPanelHeight(18, false, 25, true), 2 + 1 + queuedInputRows(3, true) + 1);
});

test("while a queue is shown the ceiling of the field leaves the panel its rows", () => {
  // The panel folded, with its margin: what one click always brings it to.
  assert.equal(queuedInputReservedRows(0, true), 0);
  // One input: its text, its button, two borders, the hint, the margin.
  assert.equal(queuedInputReservedRows(1, true), 1 + 1 + 2 + 1 + 1);
  assert.equal(queuedInputReservedRows(1, false), 1 + 2 + 1 + 1);
  // Three inputs: no fold row. More: the fold row.
  assert.equal(queuedInputReservedRows(3, true), 2 + 1 + queuedInputRows(3, true) + 1);
  assert.equal(queuedInputReservedRows(18, true), 2 + 1 + queuedInputRows(3, true) + 1 + 1);
  assert.equal(queuedInputReservedRows(18, false), 2 + 1 + 3 + 1 + 1);

  // Without a panel the ceiling is the one it always was: the rows of the
  // terminal less the eighteen the rest of the screen keeps. With one, the
  // rows of the panel come off that as well, the stock six staying the floor.
  assert.equal(inputPaneMaxEditorRows(51), 33);
  assert.equal(inputPaneMaxEditorRows(51, 13), 20);
  assert.deepEqual(inputPaneDragLimits(33, 51, 13), { max: 20, min: 20 });
  assert.deepEqual(inputPaneDragLimits(undefined, 51, 13), { max: 6, min: 2 });
});

async function startBusyTui(
  options: {
    composerRows?: number;
    height: number;
    sendQueuedNow?: TuiOptions["sendQueuedNow"];
    width?: number;
  } = { height: 51 },
) {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: options.height,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: options.width ?? 150,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  let finishTurn!: () => void;
  const turn = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  let queuedCount = 0;
  const tuiOptions: TuiOptions = {
    initialComposerRows: options.composerRows,
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    sendQueuedNow: options.sendQueuedNow,
    sendInput: async () => {
      queuedCount += 1;
      return {
        kind: "queued" as const,
        pendingInputId: `pending-${queuedCount}`,
        queueLength: queuedCount,
        turnId: "turn-1" as never,
      };
    },
    submitPrompt: async () => {
      await turn;
      return { response: "done" };
    },
    workspaceDirectory: "/test/workspace",
  };
  let outcome: Promise<number> | undefined;
  await act(async () => {
    outcome = runTuiWithRenderer(tuiOptions, terminal.renderer);
    await terminal.renderOnce();
  });
  // The commit of a change lands at the end of its act; the cut of the window
  // needs a frame to measure the column and one more to show the cut.
  const paint = async (frames = 3) => {
    for (let frame = 0; frame < frames; frame += 1) {
      await act(async () => {
        await settle();
        await terminal.renderOnce();
      });
    }
  };
  const frameRows = async () => {
    await paint();
    return terminal.captureCharFrame().split("\n");
  };
  const type = async (text: string) => {
    await act(async () => {
      await terminal.mockInput.typeText(text);
      await settle();
    });
  };
  const press = async (key: () => void) => {
    await act(async () => {
      key();
      await settle();
    });
  };
  const queue = async (...texts: string[]) => {
    for (const text of texts) {
      await type(text);
      await press(() => terminal.mockInput.pressEnter());
    }
  };
  const find = async (needle: string) => {
    const rows = await frameRows();
    const row = rows.findIndex((line) => line.includes(needle));
    const column = rows[row]?.indexOf(needle) ?? -1;
    assert.ok(row >= 0 && column >= 0, `${needle} is on the screen:\n${rows.join("\n")}`);
    return { column, row };
  };
  const click = async (target: { column: number; row: number }) => {
    await act(async () => {
      await terminal.mockMouse.click(target.column + 2, target.row);
      await settle();
    });
  };
  const dragTopBorder = async (fromY: number, toY: number) => {
    await act(async () => {
      await terminal.mockMouse.drag(40, fromY, 40, toY, 0, { delayMs: 0 });
    });
  };
  const windowRows = () =>
    findNode(terminal.renderer, "ScrollBoxRenderable", QUEUED_INPUT_LIST_ID)?.height;
  // The first prompt starts the turn; everything typed after it is queued.
  await type("work");
  await press(() => terminal.mockInput.pressEnter());

  const close = async () => {
    await act(async () => {
      finishTurn();
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  };
  return {
    click,
    close,
    dragTopBorder,
    find,
    frameGeometry: () => frameGeometry(terminal.renderer),
    frameRows,
    mockInput: terminal.mockInput,
    press,
    queue,
    type,
    windowRows,
  };
}

// The last row of the column is the status row under the composer; the frame
// of the composer ends on the row above it. Painted first: the cut of the
// window is made by a frame that measured the column before it.
// The last row of the column is the status row under the composer; the frame
// of the composer ends on the row above it.
const lastContentRow = (height: number) => height - 2;

async function assertOnScreen(tui: Awaited<ReturnType<typeof startBusyTui>>, height: number) {
  const rows = await tui.frameRows();
  const last = lastContentRow(height);
  assert.equal(
    tui.frameGeometry().bottom,
    last,
    `the frame ends above the status row:\n${rows.join("\n")}`,
  );
  assert.match(rows[last - 1] ?? "", /^\s*╰/, `the bottom border:\n${rows[last - 1]}`);
  assert.ok(rows[last]?.includes("esc to interrupt"), `the status row:\n${rows[last]}`);
  return rows;
}

const seventeeen = () => Array.from({ length: 17 }, (_, index) => `q${index + 1}`);

test("a long revealed queue leaves the composer and its status row on the screen (51 rows, a field of five)", async () => {
  // The report of 2026-12-01: 51 rows, the field dragged to five, a queue of
  // eighteen. The window took 29 rows; the column had 24 for everything else.
  const tui = await startBusyTui({
    composerRows: 5,
    height: 51,
    sendQueuedNow: async () => ({ kind: "interrupting" }),
  });
  try {
    await tui.queue(...seventeeen());
    await tui.click(await tui.find("+ 14 more queued"));
    const rows = await assertOnScreen(tui, 51);
    assert.ok(
      rows.some((line) => line.includes("-14 less")),
      JSON.stringify(rows),
    );
    // The window: 51 - 2 - 5 - (5 + 4) - 1 - 9 rows, the transcript above it
    // keeping its eight.
    assert.equal(tui.windowRows(), 25);
    assert.deepEqual(tui.frameGeometry(), { bottom: 49, height: 9, top: 40 });
    assert.equal(
      rows.findIndex((line) => line.includes("Queue (17)")),
      10,
    );
  } finally {
    await tui.close();
  }
});

test("a revealed queue fits a short terminal with the stock field as well (30 rows)", async () => {
  const tui = await startBusyTui({
    height: 30,
    sendQueuedNow: async () => ({ kind: "interrupting" }),
  });
  try {
    await tui.queue(...seventeeen());
    await tui.click(await tui.find("+ 14 more queued"));
    await assertOnScreen(tui, 30);
    // 30 - 2 - 5 - (2 + 4) - 1 - 9.
    assert.equal(tui.windowRows(), 7);
    assert.deepEqual(tui.frameGeometry(), { bottom: 28, height: 6, top: 22 });
  } finally {
    await tui.close();
  }
});

test("a list of suggestions opened between the queue and the composer is cut from the window, and given back when it closes", async () => {
  const tui = await startBusyTui({
    composerRows: 5,
    height: 51,
    sendQueuedNow: async () => ({ kind: "interrupting" }),
  });
  try {
    await tui.queue(...seventeeen());
    await tui.click(await tui.find("+ 14 more queued"));
    await assertOnScreen(tui, 51);
    assert.equal(tui.windowRows(), 25);

    // A mode command typed while the queue is shown: its list opens under
    // the panel, next to the field, and the window gives up the rows it takes.
    await tui.type("/mode");
    let rows = await assertOnScreen(tui, 51);
    // Local patch (terminal-queue-order): the queue stays right under the
    // transcript; the list of the modes lies between the panel and the frame
    // of the composer, the way a completion sits by its field.
    const rowOf = (lines: string[], needle: string) =>
      lines.findIndex((line) => line.includes(needle));
    const queueTop = rowOf(rows, "Queue (17)");
    const modesTop = rowOf(rows, "Modes");
    const frameTop = rowOf(rows, "╭");
    assert.ok(queueTop >= 0 && queueTop < modesTop && modesTop < frameTop, JSON.stringify(rows));
    const cut = tui.windowRows();
    assert.ok(cut !== undefined && cut < 25, `the window shrank: ${cut}`);
    assert.deepEqual(tui.frameGeometry(), { bottom: 49, height: 9, top: 40 });

    // The draft without the command: the list closes, the window is back.
    for (let index = 0; index <= "/mode".length; index += 1) {
      await tui.press(() => tui.mockInput.pressBackspace());
    }
    rows = await assertOnScreen(tui, 51);
    assert.equal(
      rows.some((line) => line.includes("Modes")),
      false,
      JSON.stringify(rows),
    );
    assert.equal(tui.windowRows(), 25);
  } finally {
    await tui.close();
  }
});

test("a field dragged tall leaves the queue panel its rows", async () => {
  const tui = await startBusyTui({
    height: 32,
    sendQueuedNow: async () => ({ kind: "interrupting" }),
  });
  try {
    // The stock field, then the top border pulled to the top of the screen:
    // the ceiling of a 32-row terminal is fourteen rows of the field.
    assert.deepEqual(tui.frameGeometry(), { bottom: 30, height: 6, top: 24 });
    await tui.dragTopBorder(24, 0);
    await assertOnScreen(tui, 32);
    assert.deepEqual(tui.frameGeometry(), { bottom: 30, height: 18, top: 12 });

    // One queued input: the panel takes six rows (its text, its button, two
    // borders, the hint, the margin), and the field leaves them: fourteen
    // rows of the field become eight while the queue is shown.
    await tui.queue("follow-up");
    const rows = await assertOnScreen(tui, 32);
    assert.ok(
      rows.some((line) => line.includes("Queue (1)")),
      JSON.stringify(rows),
    );
    assert.deepEqual(tui.frameGeometry(), { bottom: 30, height: 12, top: 18 });
  } finally {
    await tui.close();
  }
});

// Local patch (terminal-queue-fit): the window draws the thumb of its
// scrollbar like the transcript does. Before, the slider was hidden and a list
// longer than its window gave no sign of where its rows were.

const PANEL_WIDTH = 70;
const PANEL_HEIGHT = 30;
// The panel fills the screen from its corner: a border, a column of padding,
// and the scrollbar of the window in that padding.
const WINDOW_TOP = 2;
const WINDOW_ROWS = 5;
// Five inputs with their buttons and the lines between them.
const LIST_ROWS = 14;
const BLOCK_GLYPHS = /[\u2580\u2584\u2588]/;
type Span = { bg?: { buffer: Record<string, number> }; text: string; width?: number };
type ScrollBoxLike = {
  scrollHeight: number;
  scrollTop: number;
  verticalScrollBar: { visible: boolean; slider: { x: number } };
};

function PanelHarness(): React.ReactElement {
  const inputs: QueuedInput[] = ["one", "two", "three", "four", "five"].map((name, index) => ({
    id: `pending-${index + 1}`,
    text: `queued input ${name}`,
  }));
  const fold = useQueuedInputFold(inputs.length);
  return h(QueuedInputPanel, {
    contentWidth: PANEL_WIDTH - 6,
    expanded: fold.expanded,
    inputs,
    listMaxRows: WINDOW_ROWS,
    onSendQueuedNow: () => assert.fail("no click expected"),
    onToggleExpansion: fold.toggle,
  });
}

async function mountPanel() {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: PANEL_HEIGHT,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: PANEL_WIDTH,
  });
  const root = createRoot(terminal.renderer);
  const paint = async (frames = 2) => {
    for (let frame = 0; frame < frames; frame += 1) {
      await act(async () => {
        await settle();
        await terminal.renderOnce();
      });
    }
  };
  await act(async () => {
    root.render(h(PanelHarness, null));
    await terminal.renderOnce();
  });
  await paint();
  const renderer = terminal.renderer as CliRenderer;
  const scroller = () =>
    (findNode(renderer, "ScrollBoxRenderable", QUEUED_INPUT_LIST_ID) as unknown as
      | ScrollBoxLike
      | undefined) ?? null;
  const spansOf = (row: number) =>
    (terminal.captureSpans() as unknown as { lines: Array<{ spans: Span[] }> }).lines[row]?.spans ??
    [];
  // The cell of the column of the scrollbar on a row: the color of its
  // background, as the buffer of the parsed color.
  const cell = (row: number) => {
    const column = scroller()?.verticalScrollBar.slider.x;
    assert.ok(column !== undefined, "the window has its scrollbar");
    let start = 0;
    for (const span of spansOf(row)) {
      const end = start + (span.width ?? [...span.text].length);
      if (column >= start && column < end) {
        return {
          background: span.bg === undefined ? undefined : JSON.stringify(span.bg.buffer),
          character: span.text.charAt(column - start) ?? " ",
        };
      }
      start = end;
    }
    return { background: undefined, character: " " };
  };
  const muted = () => JSON.stringify(parseColor(String(palette.muted)).buffer);
  const thumb = () => {
    const rows = Array.from({ length: WINDOW_ROWS }, (_, index) => WINDOW_TOP + index).filter(
      (row) => cell(row).background === muted(),
    );
    if (rows.length === 0) return null;
    assert.deepEqual(
      rows,
      rows.map((_, index) => rows[0] + index),
      "the thumb is one run of rows",
    );
    return { size: rows.length, start: rows[0] - WINDOW_TOP };
  };
  const click = async (column: number, row: number) => {
    await act(async () => {
      await terminal.mockMouse.click(column, row);
      await settle();
    });
    await paint();
  };
  const wheel = async (turns: number) => {
    await act(async () => {
      for (let turn = 0; turn < turns; turn += 1) {
        await terminal.mockMouse.scroll(30, WINDOW_TOP + 2, "down");
      }
      await settle();
    });
    await paint();
  };
  const drag = async (fromRow: number, toRow: number) => {
    const column = scroller()?.verticalScrollBar.slider.x;
    assert.ok(column !== undefined, "the window has its scrollbar");
    await act(async () => {
      await terminal.mockMouse.pressDown(column, fromRow);
      await settle();
    });
    await act(async () => {
      await terminal.mockMouse.moveTo(column, toRow);
      await settle();
    });
    await act(async () => {
      await terminal.mockMouse.release(column, toRow);
      await settle();
    });
    await paint();
  };
  const close = async () => {
    await act(async () => {
      terminal.renderer.destroy();
    });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  };
  const find = async (needle: string) => {
    const rows = terminal.captureCharFrame().split("\n");
    const row = rows.findIndex((line) => line.includes(needle));
    const column = rows[row]?.indexOf(needle) ?? -1;
    assert.ok(row >= 0 && column >= 0, `${needle} is on the screen:\n${rows.join("\n")}`);
    return { column, row };
  };
  return { cell, click, close, drag, find, paint, scroller, thumb, wheel };
}

test("the thumb of the window: its colors, the wheel, a press on the track and a drag", async () => {
  const view = await mountPanel();
  try {
    // Folded: no window.
    assert.equal(view.scroller(), null);
    // The fold row reveals the list.
    const more = await view.find("more queued");
    await view.click(more.column, more.row);
    assert.ok(view.scroller(), "revealed, the list is a window");
    // The list is longer than its window: the stock scrollbar shows itself.
    assert.equal(view.scroller()?.scrollHeight, LIST_ROWS);
    assert.equal(view.scroller()?.verticalScrollBar.visible, true);
    const panel = JSON.stringify(parseColor(String(palette.panel)).buffer);
    // No block glyph in the column of the scrollbar: the stock thumb is made
    // of them. The track is the panel, the thumb two rows of the muted text
    // at the top: round(5 rows of the window * 5 / 14).
    const column = Array.from({ length: WINDOW_ROWS }, (_, index) => view.cell(WINDOW_TOP + index));
    assert.equal(
      column.some((part) => BLOCK_GLYPHS.test(part.character)),
      false,
    );
    for (const [index, part] of column.entries()) {
      assert.equal(
        part.background,
        index < 2 ? JSON.stringify(parseColor(String(palette.muted)).buffer) : panel,
        `row ${index}`,
      );
    }
    assert.deepEqual(view.thumb(), { size: 2, start: 0 });

    // The wheel to the end of the list: the thumb travels to the end.
    await view.wheel(LIST_ROWS - WINDOW_ROWS);
    assert.equal(view.scroller()?.scrollTop, LIST_ROWS - WINDOW_ROWS);
    assert.deepEqual(view.thumb(), { size: 2, start: 3 });

    // A press on the track above the thumb jumps there.
    const trackColumn = view.scroller()?.verticalScrollBar.slider.x ?? assert.fail("no column");
    await view.click(trackColumn, WINDOW_TOP);
    assert.equal(view.scroller()?.scrollTop, 0);

    // A drag of the thumb: the press on the thumb, the move three rows down,
    // the thumb follows the pointer to the end of the track.
    await view.drag(WINDOW_TOP, WINDOW_TOP + 3);
    assert.equal(view.scroller()?.scrollTop, LIST_ROWS - WINDOW_ROWS);
  } finally {
    await view.close();
  }
});
