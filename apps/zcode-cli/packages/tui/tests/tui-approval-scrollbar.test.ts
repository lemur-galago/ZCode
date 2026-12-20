import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent, ScrollBoxRenderable } from "@mbears/opentui-core";
import { parseColor } from "@mbears/opentui-core";
import type { AskUserQuestionInput, PermissionBrokerRequest } from "@zcode/contracts";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import {
  handleApprovalKey,
  scrollShownApprovalBody,
  turnShownApprovalBody,
} from "../src/app-approval.js";
import { ApprovalPanel } from "../src/app-approval-panel.js";
import {
  approvalPanelMaxRows,
  approvalScrollbarTop,
  PANEL_PADDING_ROWS,
  wheeledWindowOffset,
  windowThumbGeometry,
  WHEEL_LINES,
  WINDOW_SCROLLBAR_ID,
  type BodyWindow,
} from "../src/app-approval-window.js";
import type { ApprovalPrompt } from "../src/app-model.js";
import { createQuestionPromptState } from "../src/app-question-state.js";
import { BUILTIN_TUI_THEMES, setActiveTuiThemeMode } from "../src/theme/index.js";

// Local patch (approval-scrollbar): the window of the body of the panel had no scrollbar: a
// thumb is drawn in the right padding of the panel now, beside the rows of the window, the way
// the sidebar draws its own. It is dragged, a press beside it jumps there, and the wheel over
// the panel moves the window.

const WIDTH = 60;
const HEIGHT = 26;
const BLOCK_GLYPHS = /[\u2580\u2584\u2588\u2590\u258c]/;
type View = Awaited<ReturnType<typeof testRender>>;
type Span = { bg?: { buffer: Record<string, number> }; text: string; width?: number };
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

const open: BodyWindow = { anchors: new Map(), offset: 0, rows: 6, total: 12 };

test("the thumb takes the share of the window in the body and travels to its ends", () => {
  // Half of the body is in the window: half of the rows of the track.
  assert.deepEqual(windowThumbGeometry(open), { size: 3, start: 0 });
  assert.deepEqual(windowThumbGeometry({ ...open, offset: 3 }), { size: 3, start: 2 });
  assert.deepEqual(windowThumbGeometry({ ...open, offset: 6 }), { size: 3, start: 3 });
  // A long body keeps a thumb of one row, at the end of the track.
  assert.deepEqual(windowThumbGeometry({ ...open, offset: 94, total: 100 }), { size: 1, start: 5 });
  // A window of two rows has one row of thumb at each end.
  assert.deepEqual(windowThumbGeometry({ ...open, offset: 0, rows: 2 }), { size: 1, start: 0 });
  assert.deepEqual(windowThumbGeometry({ ...open, offset: 10, rows: 2 }), { size: 1, start: 1 });
  // Nothing to scroll: no thumb.
  assert.equal(windowThumbGeometry({ ...open, offset: 0, total: 6 }), null);
});

test("a turn of the wheel moves the window by three lines, as far as the body allows", () => {
  assert.equal(WHEEL_LINES, 3);
  assert.equal(wheeledWindowOffset(open, "down"), 3);
  assert.equal(wheeledWindowOffset({ ...open, offset: 4 }, "down"), 6);
  // The end: no further.
  assert.equal(wheeledWindowOffset({ ...open, offset: 5 }, "down"), 6);
  assert.equal(wheeledWindowOffset({ ...open, offset: 6 }, "down"), undefined);
  assert.equal(wheeledWindowOffset(open, "up"), undefined);
  assert.equal(wheeledWindowOffset({ ...open, offset: 4 }, "up"), 1);
  // A body that fits, a turn along the other axis, no window: nothing.
  assert.equal(wheeledWindowOffset({ ...open, total: 6 }, "down"), undefined);
  assert.equal(wheeledWindowOffset(open, "left"), undefined);
  assert.equal(wheeledWindowOffset(open, undefined), undefined);
  assert.equal(wheeledWindowOffset(undefined, "down"), undefined);
});

test("the column starts under the padding of the panel, and under its line over the window", () => {
  assert.equal(PANEL_PADDING_ROWS, 1);
  assert.equal(approvalScrollbarTop(false), 1);
  assert.equal(approvalScrollbarTop(true), 2);
});

test("the thumb of a question is drawn beside the rows of its window, filled, in the color of the muted text", async () => {
  const screen = await showPanel(questionPrompt());
  try {
    const { column, panel } = screen.parts();
    const { rows, total } = screen.state().window!;
    // The share of the window in the body, from the top of the track.
    const size = Math.max(1, Math.round((rows * rows) / total));
    assert.deepEqual(screen.thumb(), { size, start: 0 });
    assert.equal(screen.thumbRows()[0], column.y);
    assert.equal(column.height, rows);

    // Background color only: no glyph of the font, whatever the theme.
    const characters = screen.columnCharacters();
    assert.deepEqual([...characters].sort(), [" "]);
    assert.ok(![...characters].some((character) => BLOCK_GLYPHS.test(character)));
    // The color is the one of the muted text of the theme, read at every drawing.
    assert.equal(screen.thumbColor(), colorOf("dark", "textMuted"));
    await screen.theme("light");
    assert.deepEqual(screen.thumb(), { size, start: 0 });
    assert.equal(screen.thumbColor(), colorOf("light", "textMuted"));
    await screen.theme("dark");

    // Where the thumb is not, the padding column is the panel itself.
    assert.equal(
      screen.cellColor(column.y + column.height - 1),
      colorOf("dark", "backgroundPanel"),
    );
    // The panel is as tall as the cap, the hint under the window.
    assert.equal(panel.height, approvalPanelMaxRows(HEIGHT));
    assert.ok(screen.rows().some((line) => line.includes("Enter answers, s skips")));
  } finally {
    await screen.close();
  }
});

test("the thumb follows the window, to the end of its track and back", async () => {
  const screen = await showPanel(questionPrompt());
  try {
    const { column } = screen.parts();
    const { rows, total } = screen.state().window!;
    const size = Math.max(1, Math.round((rows * rows) / total));
    const travel = rows - size;

    await screen.press("end", true);
    assert.deepEqual(screen.thumb(), { size, start: travel });
    assert.equal(screen.thumbRows().at(-1), column.y + column.height - 1);

    await screen.press("home", true);
    assert.deepEqual(screen.thumb(), { size, start: 0 });
  } finally {
    await screen.close();
  }
});

test("a drag of the thumb scrolls the window with the pointer, a press beside it jumps there", async () => {
  const screen = await showPanel(questionPrompt());
  try {
    const { column } = screen.parts();
    const { rows, total } = screen.state().window!;
    const size = Math.max(1, Math.round((rows * rows) / total));
    const travel = rows - size;
    const last = total - rows;
    const at = (start: number) => Math.round((start / travel) * last);
    const x = screen.parts().column.x;

    // On the thumb, three rows down: the thumb keeps its grip on the pointer.
    await screen.drag(x, column.y + 1, column.y + 4);
    assert.equal(screen.offset(), at(3));
    assert.deepEqual(screen.thumb(), { size, start: 3 });

    // Below the thumb: the thumb lands under the pointer, as far as it travels.
    await screen.press("home", true);
    await screen.click(x, column.y + rows - 1);
    assert.equal(screen.offset(), last);

    // A drag that leaves the track stops at its start.
    await screen.drag(x, column.y + rows - 1 - Math.floor(size / 2), column.y - 3);
    assert.equal(screen.offset(), 0);
    // The column is a control: none of this selected anything.
    assert.equal(screen.view.renderer.hasSelection, false);
    // The selection of the question did not move with the window.
    assert.equal(screen.state().selectedOptionIndex, 0);
  } finally {
    await screen.close();
  }
});

test("the wheel over the panel moves the window by three lines, and the panel behind gets no turn", async () => {
  const screen = await showPanel(questionPrompt());
  try {
    const { column, panel } = screen.parts();
    const { rows, total } = screen.state().window!;
    const last = total - rows;
    const textX = panel.x + 10;

    // Over the text of the window.
    await screen.wheel(textX, column.y + 2, "down");
    assert.equal(screen.offset(), WHEEL_LINES);
    // Over the thumb.
    await screen.wheel(column.x, column.y, "down");
    assert.equal(screen.offset(), 2 * WHEEL_LINES);
    await screen.wheel(textX, column.y, "up");
    assert.equal(screen.offset(), WHEEL_LINES);
    // The turn that moved the window went no further than the panel.
    assert.deepEqual(screen.behind, []);

    // To the end: the turns past it are left to what lies behind the panel.
    await screen.wheel(textX, column.y, "down", Math.ceil(last / WHEEL_LINES));
    assert.equal(screen.offset(), last);
    assert.deepEqual(screen.behind, []);
    await screen.wheel(textX, column.y, "down");
    assert.equal(screen.offset(), last);
    assert.deepEqual(screen.behind, ["down"]);

    // And the same at the start.
    await screen.wheel(textX, column.y, "up", Math.ceil(last / WHEEL_LINES));
    assert.equal(screen.offset(), 0);
    await screen.wheel(textX, column.y, "up");
    assert.equal(screen.offset(), 0);
    assert.deepEqual(screen.behind, ["down", "up"]);
  } finally {
    await screen.close();
  }
});

// Local patch (question-panel-wheel): found in a window on the build of the scrollbar. The thumb
// of a tall question was drawn, but a turn of the wheel over it moved nothing and the thumb did
// not drag: the panel of an approval kept the two callbacks from the question it showed.
test("the question gets the wheel and the thumb from the panel of the approval area, as the request does", async () => {
  const onScrollBody = () => undefined;
  const onTurnBody = () => undefined;
  const shown = ApprovalPanel({
    approval: questionPrompt(),
    contentWidth: WIDTH,
    maxRows: approvalPanelMaxRows(HEIGHT),
    onScrollBody,
    onTurnBody,
  }) as React.ReactElement<{ onScrollBody?: unknown; onTurnBody?: unknown }>;
  assert.equal(shown.props.onScrollBody, onScrollBody);
  assert.equal(shown.props.onTurnBody, onTurnBody);

  // And through the drawing: one turn over the text, one drag of the thumb.
  const screen = await showPanel(questionPrompt());
  try {
    const { column, panel } = screen.parts();
    await screen.wheel(panel.x + 10, column.y + 2, "down");
    assert.equal(screen.offset(), WHEEL_LINES);
    const x = screen.parts().column.x;
    await screen.drag(x, column.y + 1, column.y + 4);
    assert.ok((screen.offset() ?? 0) > WHEEL_LINES);
  } finally {
    await screen.close();
  }
});

test("a question that fits has no column, and the wheel over it is left alone", async () => {
  const screen = await showPanel(questionPrompt(shortQuestion));
  try {
    assert.equal(screen.state().window, undefined);
    assert.equal(screen.partsMaybe().column, undefined);
    const panel = screen.partsMaybe().panel;
    assert.ok(panel);
    await screen.wheel(panel.x + 10, panel.y + 3, "down");
    assert.deepEqual(screen.behind, ["down"]);
    assert.equal(screen.offset(), undefined);
  } finally {
    await screen.close();
  }
});

test("the request of an approval has the same thumb, under its line over the window", async () => {
  const screen = await showPanel(approvalPrompt(script));
  try {
    const { column, panel } = screen.parts();
    const window = screen.approval().window!;
    assert.ok(window);
    assert.equal(column.height, window.rows);
    // The padding, then the line that says which lines are in the window, then the window.
    assert.equal(column.y, panel.y + 1 + approvalScrollbarTop(true));
    assert.match(screen.rows()[panel.y + 1 + PANEL_PADDING_ROWS] ?? "", /^│ Lines 1-\d+ of \d+\./);
    assert.equal(screen.thumbRows()[0], column.y);
    assert.equal(screen.thumbColor(), colorOf("dark", "textMuted"));

    // The thumb and the wheel move the request; the decisions keep Up and Down for themselves.
    await screen.click(column.x, column.y + column.height - 1);
    assert.equal(screen.approval().bodyScroll, window.total - window.rows);
    await screen.wheel(panel.x + 10, column.y, "up");
    assert.equal(screen.approval().bodyScroll, window.total - window.rows - WHEEL_LINES);
    await screen.press("up");
    assert.equal(screen.approval().selectedDecision, "allow_project");
    assert.equal(screen.approval().bodyScroll, window.total - window.rows - WHEEL_LINES);
  } finally {
    await screen.close();
  }
});

test("the thumb and the wheel move the request or the question the panel shows, the first of the queue", () => {
  const question = questionPrompt();
  const request = approvalPrompt({ command: "ls -la", description: "List the directory" });
  let queue = [request, question];
  const setQueue = (update: React.SetStateAction<ApprovalPrompt[]>) => {
    queue = typeof update === "function" ? update(queue) : update;
  };
  scrollShownApprovalBody(setQueue, 12);
  assert.equal(queue[0].bodyScroll, 12);
  assert.equal(queue[1].bodyScroll, undefined);
  const scrolled = queue[0];

  queue = [question, scrolled];
  scrollShownApprovalBody(setQueue, 5);
  assert.equal(queue[0].questionState?.bodyScroll, 5);
  // The rest of the state is carried as it was, and the other request is not touched.
  assert.equal(queue[0].questionState?.input, tallQuestion);
  assert.equal(queue[1], scrolled);
  assert.equal(queue[1].bodyScroll, 12);

  // An empty queue stays empty.
  queue = [];
  scrollShownApprovalBody(setQueue, 3);
  assert.deepEqual(queue, []);
});

const script = Array.from({ length: 20 }, (_, index) => `    line ${index + 1} of the script`).join(
  "\n",
);

const shortQuestion: AskUserQuestionInput = {
  questions: [
    {
      header: "Launch",
      multiSelect: false,
      options: [
        { description: "On the stand of the customer", label: "Launch" },
        { description: "As it is, with the report", label: "Do not launch" },
      ],
      question: "Launch the check now?",
    },
  ],
};

const tallQuestion: AskUserQuestionInput = {
  questions: [
    {
      header: "Launch",
      multiSelect: false,
      options: [
        {
          description:
            "Port 7655/7654 is free, the san database on santamaster, your server is not touched. " +
            "After the fix the start takes ten to twenty minutes.",
          label: "Launch in SantaMaster (Recommended)",
        },
        {
          description:
            "The santaai database is the one checked with SQL. Stop your own WMS from the other " +
            "clone first, the process and the ports are in the report.",
          label: "Santa AI once 7653 is free",
        },
        {
          description:
            "I leave the fix unverified by a launch. The report as is, with the list of the files " +
            "that changed and the lines to look at.",
          label: "Do not launch",
        },
      ],
      question:
        "Launch the check now? The server of the customer is up, the kit is copied, and the check " +
        "takes about ten minutes. The report goes to the chat and to the file of the stand. " +
        [
          "Before the launch the kit is copied to the stand and the hash of every file is compared with the one of the build.",
          "The database of the stand is a copy of yesterday, so the check of the register sees the documents of that day only.",
          "During the check the server of the stand is busy: nobody can work in it, and the jobs of the scheduler wait.",
        ].join(" "),
    },
  ],
};

function approvalPrompt(input: unknown): ApprovalPrompt {
  return {
    cleanup: () => undefined,
    reject: () => undefined,
    request: {
      input,
      mode: "build",
      reason: "explicit approval",
      requestedAt: new Date(0),
      requestId: "permission-1",
      riskLevel: "high",
      ruleId: "rule-1",
      sessionId: "session-1" as PermissionBrokerRequest["sessionId"],
      toolCallId: "tool-call-1" as PermissionBrokerRequest["toolCallId"],
      toolName: "Bash",
      traceId: "trace-1" as PermissionBrokerRequest["traceId"],
    },
    resolve: () => undefined,
    // Deny is what the panel points at when it comes up.
    selectedDecision: "deny",
  };
}

function questionPrompt(input: AskUserQuestionInput = tallQuestion): ApprovalPrompt {
  return { ...approvalPrompt({ command: "x" }), questionState: createQuestionPromptState(input) };
}

// The same wiring as the view: the queue is the state, the panel moves its first item.
type Parts = { column: ScrollBoxRenderable; panel: ScrollBoxRenderable };
type Screen = Awaited<ReturnType<typeof showPanel>>;

// The queue of the view and its setter, as the app has them, for the keys.
let live:
  | { queue: ApprovalPrompt[]; setQueue: React.Dispatch<React.SetStateAction<ApprovalPrompt[]>> }
  | undefined;

function PanelView({ initial }: { initial: ApprovalPrompt }): React.ReactElement {
  const [queue, setQueue] = React.useState<ApprovalPrompt[]>([initial]);
  live = { queue, setQueue };
  const first = queue[0];
  if (!first) return React.createElement("box", { style: { height: 1, width: WIDTH } });
  const onScrollBody = (offset: number) => scrollShownApprovalBody(setQueue, offset);
  const onTurnBody = (lines: number) => turnShownApprovalBody(setQueue, lines);
  const maxRows = approvalPanelMaxRows(HEIGHT)!;
  return React.createElement(
    "box",
    {
      id: "behind",
      onMouseScroll: (event: { scroll?: { direction?: string } }) => {
        behind.push(event.scroll?.direction ?? "?");
      },
      style: { flexDirection: "column", height: "100%", width: "100%" },
    },
    // Local patch (question-panel-wheel): as the view shows it - the area of the approvals hands
    // the callbacks to the panel of an approval, and that panel hands them to the question it
    // shows. The host called the question panel itself, and so did not see that the panel left
    // the question without them: in a window a turn of the wheel over a question moved nothing.
    React.createElement(ApprovalPanel, {
      approval: first,
      contentWidth: WIDTH,
      maxRows,
      onScrollBody,
      onTurnBody,
    }),
  );
}

const behind: string[] = [];

async function showPanel(initial: ApprovalPrompt): Promise<{
  approval: () => ApprovalPrompt;
  /** The turns of the wheel that reached the box behind the panel. */
  readonly behind: string[];
  cellColor: (y: number, x?: number) => string;
  click: (x: number, y: number) => Promise<void>;
  close: () => Promise<void>;
  columnCharacters: () => Set<string>;
  drag: (x: number, fromY: number, toY: number) => Promise<void>;
  offset: () => number | undefined;
  parts: () => Parts;
  partsMaybe: () => Partial<Parts>;
  press: (name: string, ctrl?: boolean) => Promise<void>;
  rows: () => string[];
  state: () => NonNullable<ApprovalPrompt["questionState"]>;
  theme: (mode: "dark" | "light") => Promise<void>;
  thumb: () => { size: number; start: number } | null;
  thumbColor: () => string;
  thumbRows: () => number[];
  view: View;
  wheel: (x: number, y: number, direction: "down" | "up", turns?: number) => Promise<void>;
}> {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  behind.length = 0;
  let view: View | undefined;
  await act(async () => {
    view = await testRender(React.createElement(PanelView, { initial }), {
      height: HEIGHT,
      width: WIDTH + 4,
    });
    await view.flush();
  });
  if (!view) throw new Error("The panel was not rendered.");
  const paint = async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      await act(async () => {
        await settle();
        await view?.renderOnce();
      });
    }
  };
  await paint();
  const columnOf = () =>
    view?.renderer.root.findDescendantById(WINDOW_SCROLLBAR_ID) as ScrollBoxRenderable | undefined;
  const partsMaybe = (): Partial<Parts> => {
    const column = columnOf();
    if (column) return { column, panel: column.parent as ScrollBoxRenderable };
    const behind = view?.renderer.root.findDescendantById("behind") as
      | ScrollBoxRenderable
      | undefined;
    return { panel: behind?.getChildren()[0] as ScrollBoxRenderable | undefined };
  };
  // The background color of a cell of the frame, as OpenTUI parsed it.
  const cellColor = (y: number, x = columnOf()?.x ?? -1): string => {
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
  // The rows of the thumb: those of the column colored unlike the panel. The padding row over
  // the window is the panel: the frame of the terminal ends with an empty line past its last
  // row, so the row under the window is not always there to compare with.
  const thumbRows = () => {
    const column = columnOf();
    if (!column) return [];
    const panelColor = cellColor(column.y - 1);
    return Array.from({ length: column.height }, (_, index) => column.y + index).filter(
      (y) => cellColor(y) !== panelColor,
    );
  };
  return {
    approval: () => firstOf(live!.queue),
    get behind() {
      return [...behind];
    },
    cellColor,
    click: async (x, y) => {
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
    },
    columnCharacters: () => {
      const column = columnOf();
      if (!column) return new Set<string>();
      const x = column.x;
      return new Set(
        (view?.captureCharFrame().split("\n") ?? [])
          .slice(column.y, column.y + column.height)
          .filter((line) => line.length > x)
          .map((line) => line.charAt(x)),
      );
    },
    drag: async (x, fromY, toY) => {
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
    offset: () => {
      const first = firstOf(live!.queue);
      return first.questionState ? first.questionState.bodyScroll : first.bodyScroll;
    },
    parts: () => {
      const parts = partsMaybe();
      assert.ok(parts.column && parts.panel, "the scrollbar of the panel");
      return parts as Parts;
    },
    partsMaybe,
    press: async (name, ctrl = false) => {
      await act(async () => {
        const current = live!;
        handleApprovalKey(
          { ctrl, name, sequence: name } as KeyEvent,
          firstOf(current.queue),
          current.setQueue,
          () => undefined,
        );
        await settle();
      });
      await paint();
    },
    rows: () => view?.captureCharFrame().split("\n") ?? [],
    state: () => {
      const state = firstOf(live!.queue).questionState;
      assert.ok(state, "a question");
      return state;
    },
    theme: async (mode) => {
      await act(async () => {
        setActiveTuiThemeMode(mode);
        await settle();
      });
      await paint();
    },
    thumb: () => {
      const rows = thumbRows();
      if (rows.length === 0) return null;
      const column = columnOf();
      assert.ok(column);
      assert.deepEqual(
        rows,
        rows.map((_, index) => rows[0] + index),
        "the thumb is one run of rows",
      );
      return { size: rows.length, start: rows[0] - column.y };
    },
    thumbColor: () => cellColor(thumbRows()[0]),
    thumbRows,
    view,
    wheel: async (x, y, direction, turns = 1) => {
      await act(async () => {
        for (let turn = 0; turn < turns; turn += 1) {
          await view?.mockMouse.scroll(x, y, direction);
        }
        await settle();
      });
      await paint();
    },
  };
}

function firstOf(queue: ApprovalPrompt[]): ApprovalPrompt {
  const first = queue[0];
  assert.ok(first, "the first request of the queue");
  return first;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// The frame keeps the colors as OpenTUI parses them.
function colorOf(mode: "dark" | "light", token: "textMuted" | "backgroundPanel"): string {
  const [red, green, blue] = parseColor(BUILTIN_TUI_THEMES[mode][token]).toInts();
  return [red, green, blue].map((part) => part.toString(16)).join(",");
}
