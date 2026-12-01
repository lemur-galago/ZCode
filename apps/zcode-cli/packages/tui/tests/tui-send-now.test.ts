import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import { QUEUED_SEND_NOW_LABEL, QueuedInputPanel } from "../src/app-queued-inputs.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (terminal-steer-send-now): every row of the queue panel carries
// its own button that asks the runtime to deliver THAT queued input now. The
// buttons are drawn only when the host wires the operation, only the label of
// a row takes the click, and Enter keeps queueing as before.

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

test("every row carries its own button at its right edge and only the label is a target", async () => {
  const width = 60;
  const sentNow: string[] = [];
  const view = await renderPanel(width, (pendingInputId) => {
    sentNow.push(pendingInputId);
  });
  try {
    const rows = view.captureCharFrame().split("\n");
    const firstRow = rows.findIndex((line) => line.includes("first queued input"));
    const secondRow = rows.findIndex((line) => line.includes("second queued input"));
    assert.ok(firstRow > 0 && secondRow > firstRow, JSON.stringify(rows));
    // One button per row, on the row of its own input; the panel no longer has
    // a button of its own at the bottom.
    assert.ok(rows[firstRow]!.includes(QUEUED_SEND_NOW_LABEL), JSON.stringify(rows[firstRow]));
    assert.ok(rows[secondRow]!.includes(QUEUED_SEND_NOW_LABEL), JSON.stringify(rows[secondRow]));
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 2, JSON.stringify(rows));
    // The button ends right before the padding and the border of the panel.
    const column = rows[secondRow]!.indexOf(QUEUED_SEND_NOW_LABEL);
    assert.equal(column + QUEUED_SEND_NOW_LABEL.length, width - 2, JSON.stringify(rows[secondRow]));
    assert.equal(rows[firstRow]!.indexOf(QUEUED_SEND_NOW_LABEL), column);

    const click = async (target: number, row: number) => {
      await act(async () => {
        await view.mockMouse.click(target, row);
      });
    };
    await click(column, firstRow);
    await click(column + QUEUED_SEND_NOW_LABEL.length - 1, secondRow);
    assert.deepEqual(sentNow, ["pending-1", "pending-2"]);
    // The text of a row and the cell before its button take no click.
    await click(rows[firstRow]!.indexOf("first queued"), firstRow);
    await click(column - 1, secondRow);
    assert.deepEqual(sentNow, ["pending-1", "pending-2"]);
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});

test("a row that cannot hold the button next to its text draws none", async () => {
  // The index, the shortest text, the gap and the label need 29 cells.
  const narrow = await renderPanel(30, () => {
    assert.fail("no button, no click");
  });
  try {
    const rows = narrow.captureCharFrame().split("\n");
    assert.ok(rows.some((line) => line.includes("queued input")), JSON.stringify(rows));
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 0, JSON.stringify(rows));
  } finally {
    await act(async () => {
      narrow.renderer.destroy();
    });
  }
  const shortest = await renderPanel(35, () => {});
  try {
    const rows = shortest.captureCharFrame().split("\n");
    assert.equal(rowsWith(rows, QUEUED_SEND_NOW_LABEL).length, 2, JSON.stringify(rows));
    const column = rows.find((line) => line.includes(QUEUED_SEND_NOW_LABEL))!.indexOf(QUEUED_SEND_NOW_LABEL);
    assert.equal(column + QUEUED_SEND_NOW_LABEL.length, 33, JSON.stringify(rows));
  } finally {
    await act(async () => {
      shortest.renderer.destroy();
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
  // given text.
  const find = async (needle: string, rowText: string = needle) => {
    let found: { column: number; row: number } | undefined;
    for (let attempt = 0; attempt < 40 && !found; attempt += 1) {
      const rows = await frameRows();
      const row = rows.findIndex((line) => line.includes(rowText));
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
  return { click, close, find, frameRows, queued, terminal, type };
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

    // Regression (2026-12-01): every row has a button of its own; a click on the
    // second row names the second input only.
    const second = await tui.find(QUEUED_SEND_NOW_LABEL, "another follow-up");
    assert.ok(second, "the second queued input has a button on its own row");
    // The panel grows upwards, so the rows are compared in one frame: each of
    // the two queued inputs has a button on its own row.
    const rowsAfter = await tui.frameRows();
    const withButton = rowsWith(rowsAfter, QUEUED_SEND_NOW_LABEL);
    assert.equal(withButton.length, 2, JSON.stringify(rowsAfter));
    assert.ok(
      withButton.some((line) => !line.includes("another") && line.includes("follow-up")),
      JSON.stringify(withButton),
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
