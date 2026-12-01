import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import {
  QUEUED_INPUT_SEPARATOR,
  QUEUED_SEND_NOW_LABEL,
  QueuedInputPanel,
} from "../src/app-queued-inputs.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (terminal-steer-send-now): every input of the queue panel carries
// its own button that asks the runtime to deliver THAT queued input now. The
// buttons are drawn only when the host wires the operation, only the label of
// a row takes the click, and Enter keeps queueing as before. The button of an
// input sits on the row under its text, where the text starts, and a line
// separates one input from the next.

const COPY = getZCodeCopy("en-US").tui;
const QUEUED_INPUTS = [
  { id: "pending-1", text: "first queued input" },
  { id: "pending-2", text: "second queued input" },
];
// The border and the padding of the panel take a cell on each side; the rows
// of the inputs get the rest of the width of the renderer.
const PANEL_CHROME_WIDTH = 6;

type SendNowHandler = (pendingInputId: string) => void;
type TextNode = { onMouseDown?: unknown; style?: unknown; text: string };

function collectTextNodes(node: unknown): TextNode[] {
  if (Array.isArray(node)) return node.flatMap(collectTextNodes);
  if (typeof node !== "object" || node === null || !("props" in node)) return [];

  const element = node as {
    props?: { children?: unknown; onMouseDown?: TextNode["onMouseDown"]; style?: unknown };
    type?: unknown;
  };
  const children = element.props?.children;
  const current =
    element.type === "text" && typeof children === "string"
      ? [{ onMouseDown: element.props?.onMouseDown, style: element.props?.style, text: children }]
      : [];
  return [...current, ...collectTextNodes(children)];
}

const panelTexts = (onSendQueuedNow?: SendNowHandler) =>
  collectTextNodes(
    QueuedInputPanel({
      contentWidth: 60,
      copy: COPY,
      inputs: QUEUED_INPUTS,
      ...(onSendQueuedNow ? { onSendQueuedNow } : {}),
    }),
  );

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

async function renderPanel(width: number, onSendQueuedNow?: SendNowHandler) {
  const view = await testRender(
    React.createElement(QueuedInputPanel, {
      contentWidth: width - PANEL_CHROME_WIDTH,
      copy: COPY,
      inputs: QUEUED_INPUTS,
      ...(onSendQueuedNow ? { onSendQueuedNow } : {}),
    }),
    { height: 10, width },
  );
  await act(async () => {
    await view.renderOnce();
  });
  return view;
}

const rowsWith = (rows: string[], needle: string) => rows.filter((line) => line.includes(needle));
// The line between two inputs: a run of its character inside the side borders
// of the panel.
const separatorRun = QUEUED_INPUT_SEPARATOR.repeat(10);
const isSeparatorLine = (line: string | undefined) => (line ?? "").includes(separatorRun);

test("without the operation the panel is the one it always was", async () => {
  assert.deepEqual(panelTexts().map((node) => node.text), [COPY.input.queuedSubmitHint]);
  const view = await renderPanel(60);
  try {
    const rows = view.captureCharFrame().split("\n");
    assert.ok(rows.some((line) => line.includes("first queued input")), JSON.stringify(rows));
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 0, JSON.stringify(rows));
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});

test("every input carries its own button under its text, a line between inputs, and only the label is a target", async () => {
  const width = 60;
  const sentNow: string[] = [];
  const view = await renderPanel(width, (pendingInputId) => {
    sentNow.push(pendingInputId);
  });
  try {
    const rows = view.captureCharFrame().split("\n");
    const firstText = rows.findIndex((line) => line.includes("first queued input"));
    const secondText = rows.findIndex((line) => line.includes("second queued input"));
    assert.ok(firstText > 0 && secondText > firstText, JSON.stringify(rows));
    // One button per input, on the row right under its text and where the text
    // starts; the line comes next, so the second text follows it; the panel no
    // longer has a button of its own at the bottom, and no line under the last.
    const firstRow = firstText + 1;
    const secondRow = secondText + 1;
    assert.ok(rows[firstRow]!.includes(QUEUED_SEND_NOW_LABEL), JSON.stringify(rows[firstRow]));
    assert.ok(rows[secondRow]!.includes(QUEUED_SEND_NOW_LABEL), JSON.stringify(rows[secondRow]));
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 2, JSON.stringify(rows));
    assert.equal(secondText, firstRow + 2, JSON.stringify(rows));
    assert.ok(isSeparatorLine(rows[firstRow + 1]), JSON.stringify(rows[firstRow + 1]));
    // The bottom border of the panel follows the button of the last input.
    assert.ok(
      rows.slice(secondRow + 2).every((line) => line.trim().length === 0),
      JSON.stringify(rows),
    );
    const column = rows[firstText]!.indexOf("first queued input");
    assert.equal(
      rows[firstRow]!.indexOf(QUEUED_SEND_NOW_LABEL),
      column,
      JSON.stringify(rows[firstRow]),
    );
    assert.equal(
      rows[secondRow]!.indexOf(QUEUED_SEND_NOW_LABEL),
      column,
      JSON.stringify(rows[secondRow]),
    );

    const click = async (target: number, row: number) => {
      await act(async () => {
        await view.mockMouse.click(target, row);
      });
    };
    await click(column, firstRow);
    await click(column + QUEUED_SEND_NOW_LABEL.length - 1, secondRow);
    assert.deepEqual(sentNow, ["pending-1", "pending-2"]);
    // The text of an input, the cell before its button and the line take no click.
    await click(rows[firstText]!.indexOf("first queued"), firstText);
    await click(column - 1, firstRow);
    await click(column, firstRow + 1);
    assert.deepEqual(sentNow, ["pending-1", "pending-2"]);
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});

test("a panel too narrow for the button under its text draws none; a wider one keeps the text whole", async () => {
  // The index and the label need 16 cells of the row.
  const narrow = await renderPanel(21, () => {
    assert.fail("no button, no click");
  });
  try {
    const rows = narrow.captureCharFrame().split("\n");
    assert.ok(
      rows.some((line) => line.includes("first")),
      JSON.stringify(rows),
    );
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 0, JSON.stringify(rows));
  } finally {
    await act(async () => {
      narrow.renderer.destroy();
    });
  }
  const shortest = await renderPanel(22, () => {});
  try {
    const rows = shortest.captureCharFrame().split("\n");
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 2, JSON.stringify(rows));
    // The border and the padding of the panel, then the index.
    const column = rows.find((line) => line.includes(QUEUED_SEND_NOW_LABEL))!.indexOf(QUEUED_SEND_NOW_LABEL);
    assert.equal(column, 6, JSON.stringify(rows));
  } finally {
    await act(async () => {
      shortest.renderer.destroy();
    });
  }
  // The button takes no cells of the text row any more: at this width the text
  // used to be cut to twelve cells.
  const wider = await renderPanel(35, () => {});
  try {
    const rows = wider.captureCharFrame().split("\n");
    assert.ok(
      rows.some((line) => line.includes("first queued input")),
      JSON.stringify(rows),
    );
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 2, JSON.stringify(rows));
  } finally {
    await act(async () => {
      wider.renderer.destroy();
    });
  }
});

async function startBusyTui(options: Pick<TuiOptions, "sendQueuedNow">) {
  const width = 110;
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 30,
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
  let finishTurn!: () => void;
  const turn = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  const queued: string[] = [];
  const tuiOptions: TuiOptions = {
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    ...options,
    sendInput: async (input) => {
      queued.push(typeof input === "string" ? input : input.text);
      return {
        kind: "queued",
        pendingInputId: `pending-${queued.length}`,
        queueLength: queued.length,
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
  const frameRows = async () => {
    await act(async () => {
      await terminal.renderOnce();
    });
    return terminal.captureCharFrame().split("\n");
  };
  // The column and the row of a label, looked for on the row that carries the
  // given text or on the row under it: the button of an input sits under its text.
  const find = async (needle: string, rowText: string = needle) => {
    let found: { column: number; row: number } | undefined;
    for (let attempt = 0; attempt < 40 && !found; attempt += 1) {
      const rows = await frameRows();
      const textRow = rows.findIndex((line) => line.includes(rowText));
      const row =
        textRow >= 0
          ? ([textRow, textRow + 1].find((candidate) => rows[candidate]?.includes(needle)) ?? -1)
          : -1;
      const column = rows[row]?.indexOf(needle) ?? -1;
      if (row >= 0 && column >= 0) found = { column, row };
      else {
        await act(async () => {
          await sleep(50);
        });
      }
    }
    return found;
  };
  const type = async (text: string) => {
    await act(async () => {
      await terminal.mockInput.typeText(text);
      await settle();
      await terminal.renderOnce();
    });
    await act(async () => {
      terminal.mockInput.pressEnter();
      await settle();
    });
  };
  const click = async (target: { column: number; row: number }) => {
    await act(async () => {
      await terminal.mockMouse.click(target.column + 2, target.row);
      await settle();
    });
  };
  // Local patch (terminal-queue-fold): a wheel turn over a target.
  const wheel = async (target: { column: number; row: number }, direction: "down" | "up") => {
    await act(async () => {
      await terminal.mockMouse.scroll(target.column + 2, target.row, direction);
      await settle();
    });
  };

  await act(async () => {
    outcome = runTuiWithRenderer(tuiOptions, terminal.renderer);
    await terminal.renderOnce();
  });
  await type("work");

  const close = async () => {
    await act(async () => {
      finishTurn();
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  };
  return { click, close, find, frameRows, queued, terminal, type, wheel };
}

test("in the whole TUI a click on the button of a row asks for that queued input to be sent now", async () => {
  const sentNow: string[] = [];
  const tui = await startBusyTui({
    sendQueuedNow: async (pendingInputId) => {
      sentNow.push(pendingInputId);
      return { kind: "interrupting" };
    },
  });
  try {
    // Enter queues as it always did: no send now.
    await tui.type("follow-up");
    assert.deepEqual(tui.queued, ["follow-up"]);
    assert.equal(sentNow.length, 0);

    const first = await tui.find(QUEUED_SEND_NOW_LABEL, "follow-up");
    assert.ok(first, "the queue panel shows the button on the row of the queued input");
    const rowsBefore = await tui.frameRows();
    assert.ok(rowsBefore.some((line) => line.includes("follow-up")), JSON.stringify(rowsBefore));

    await tui.click(first);
    // While a turn runs its status row shows the spinner and the Esc hint, so
    // the request itself is the only proof of the click here; the status of
    // a refused one is seen once the turn is over.
    assert.deepEqual(sentNow, ["pending-1"]);

    // Enter keeps queueing after the click as well.
    await tui.type("another follow-up");
    assert.deepEqual(tui.queued, ["follow-up", "another follow-up"]);

    // Regression (2026-12-01): every input has a button of its own; a click on
    // the second one names the second input only.
    const second = await tui.find(QUEUED_SEND_NOW_LABEL, "another follow-up");
    assert.ok(second, "the second queued input has a button under its own row");
    // The panel grows upwards, so the rows are compared in one frame: each of
    // the two queued inputs has a button on the row under its text, and a line
    // separates the two.
    const rowsAfter = await tui.frameRows();
    const underTheirText = rowsAfter.filter(
      (line, index) =>
        line.includes(QUEUED_SEND_NOW_LABEL) &&
        (rowsAfter[index - 1]?.includes("follow-up") ?? false),
    );
    assert.equal(underTheirText.length, 2, JSON.stringify(rowsAfter));
    const firstTextRow = rowsAfter.findIndex((line) => line.includes("follow-up"));
    assert.ok(
      isSeparatorLine(rowsAfter[firstTextRow + 2]),
      JSON.stringify(rowsAfter[firstTextRow + 2]),
    );
    await tui.click(second);
    assert.deepEqual(sentNow, ["pending-1", "pending-2"]);
  } finally {
    await tui.close();
  }
});

test("without the operation the whole TUI has no button to press", async () => {
  const tui = await startBusyTui({});
  try {
    await tui.type("follow-up");
    assert.deepEqual(tui.queued, ["follow-up"]);
    const panel = await tui.find("Submitted after the next tool call.");
    assert.ok(panel, "the queue panel is shown");
    const rows = await tui.frameRows();
    assert.ok(rows.some((line) => line.includes("Queue (1)")), JSON.stringify(rows));
    assert.ok(!rows.some((line) => line.includes(QUEUED_SEND_NOW_LABEL)), JSON.stringify(rows));
  } finally {
    await tui.close();
  }
});

// Local patch (terminal-queue-fold): the row of the hidden inputs unfolds the
// list. The terminal here has thirty rows, so the revealed list of five inputs
// gets a window of seven rows (terminal-queue-fit: the rows of the terminal
// less what the rest of the column takes): the wheel over it reaches the
// inputs beyond the first rows, and the button there sends only its input.
test("in the whole TUI the fold row reveals the list, the wheel reaches its end, and the button there sends that input", async () => {
  const sentNow: string[] = [];
  const tui = await startBusyTui({
    sendQueuedNow: async (pendingInputId) => {
      sentNow.push(pendingInputId);
      return { kind: "interrupting" };
    },
  });
  try {
    for (const index of [1, 2, 3, 4, 5]) await tui.type(`follow-up ${index}`);
    assert.deepEqual(tui.queued, [
      "follow-up 1",
      "follow-up 2",
      "follow-up 3",
      "follow-up 4",
      "follow-up 5",
    ]);
    let rows = await tui.frameRows();
    assert.ok(
      rows.some((line) => line.includes("+ 2 more queued")),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("follow-up 4")),
      false,
      JSON.stringify(rows),
    );

    await tui.click(
      (await tui.find("+ 2 more queued")) ?? assert.fail("the panel names the hidden inputs"),
    );
    rows = await tui.frameRows();
    assert.ok(
      rows.some((line) => line.includes("-2 less")),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("follow-up 5")),
      false,
      JSON.stringify(rows),
    );

    const inside =
      (await tui.find(QUEUED_SEND_NOW_LABEL, "follow-up 1")) ??
      assert.fail("a row inside the window");
    const buttonOf = (lines: string[], text: string) => {
      const textRow = lines.findIndex((line) => line.includes(text));
      return textRow >= 0 && (lines[textRow + 1]?.includes(QUEUED_SEND_NOW_LABEL) ?? false);
    };
    for (let turn = 0; turn < 40 && !buttonOf(rows, "follow-up 5"); turn += 1) {
      await tui.wheel(inside, "down");
      rows = await tui.frameRows();
    }
    assert.ok(buttonOf(rows, "follow-up 5"), JSON.stringify(rows));
    assert.equal(
      rows.some((line) => line.includes("follow-up 1")),
      false,
      JSON.stringify(rows),
    );
    // The list scrolled inside the composer area: the transcript above it and
    // the hint of the panel did not move.
    assert.ok(
      rows.some((line) => line.includes("Submitted after the next tool call.")),
      JSON.stringify(rows),
    );
    await tui.click(
      (await tui.find(QUEUED_SEND_NOW_LABEL, "follow-up 5")) ??
        assert.fail("the fifth input has its button"),
    );
    assert.deepEqual(sentNow, ["pending-5"]);
  } finally {
    await tui.close();
  }
});
