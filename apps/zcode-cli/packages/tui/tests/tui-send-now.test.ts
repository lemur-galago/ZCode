import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import { palette } from "../src/app-model.js";
import {
  QUEUED_SEND_NOW_HINT,
  QUEUED_SEND_NOW_LABEL,
  QueuedInputPanel,
} from "../src/app-queued-inputs.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (terminal-steer-send-now): the queue panel carries a button that
// asks the runtime to deliver the waiting input now. It is drawn only when the
// host wires the operation, only its label takes the click, and Enter keeps
// queueing as before.

const COPY = getZCodeCopy("en-US").tui;
const QUEUED_INPUTS = [
  { id: "pending-1", text: "first queued input" },
  { id: "pending-2", text: "second queued input" },
];

type TextNode = {
  onMouseDown?: (event: { preventDefault: () => void; stopPropagation: () => void }) => void;
  style?: unknown;
  text: string;
};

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

const panelTexts = (onSendQueuedNow?: () => void) =>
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

test("the button closes the panel and only its label is a target", () => {
  let clicks = 0;
  const nodes = panelTexts(() => {
    clicks += 1;
  });

  // The panel draws its own text nodes directly; the rows of the inputs are
  // components of their own and are not unfolded here.
  assert.deepEqual(nodes.map((node) => node.text), [
    COPY.input.queuedSubmitHint,
    QUEUED_SEND_NOW_LABEL,
    ` ${QUEUED_SEND_NOW_HINT}`,
  ]);
  // The hint and the explanation take no click; the label does.
  assert.deepEqual(
    nodes.map((node) => typeof node.onMouseDown),
    ["undefined", "function", "undefined"],
  );
  const label = nodes[1];
  assert.deepEqual(label?.style, { fg: palette.accent, flexShrink: 0 });

  let prevented = 0;
  let stopped = 0;
  label?.onMouseDown?.({
    preventDefault: () => {
      prevented += 1;
    },
    stopPropagation: () => {
      stopped += 1;
    },
  });
  assert.equal(clicks, 1);
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
});

test("without the operation the panel is the one it always was", () => {
  assert.deepEqual(panelTexts().map((node) => node.text), [COPY.input.queuedSubmitHint]);
});

test("a rendered panel draws the button inside its frame and the label takes the click", async () => {
  const width = 60;
  const height = 12;
  let clicks = 0;
  const view = await testRender(
    React.createElement(QueuedInputPanel, {
      contentWidth: width,
      copy: COPY,
      inputs: QUEUED_INPUTS,
      onSendQueuedNow: () => {
        clicks += 1;
      },
    }),
    { height, width },
  );
  try {
    await act(async () => {
      await view.renderOnce();
    });
    const rows = view.captureCharFrame().split("\n");
    const buttonRow = rows.findIndex((line) => line.includes(QUEUED_SEND_NOW_LABEL));
    assert.ok(buttonRow > 0, JSON.stringify(rows));
    // The row below the button is the bottom border of the panel: the button
    // is the last row inside the frame, nothing is painted over.
    assert.ok(rows[buttonRow + 1]?.startsWith("└"), JSON.stringify(rows[buttonRow + 1]));
    assert.ok(rows[buttonRow]?.includes(QUEUED_SEND_NOW_HINT), JSON.stringify(rows[buttonRow]));

    const column = rows[buttonRow]?.indexOf(QUEUED_SEND_NOW_LABEL) ?? -1;
    assert.ok(column > 0);
    const click = async (target: number) => {
      await act(async () => {
        await view.mockMouse.click(target, buttonRow);
      });
    };
    await click(column);
    await click(column + QUEUED_SEND_NOW_LABEL.length - 1);
    assert.equal(clicks, 2);
    // The cell before the label and the explanation next to it are not targets.
    await click(column - 1);
    await click(column + QUEUED_SEND_NOW_LABEL.length + 1);
    assert.equal(clicks, 2);
  } finally {
    await act(async () => {
      view.renderer.destroy();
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
  const waitFor = async (needle: string) => {
    let found: { column: number; row: number } | undefined;
    for (let attempt = 0; attempt < 40 && !found; attempt += 1) {
      const rows = await frameRows();
      const row = rows.findIndex((line) => line.includes(needle));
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
  return { close, frameRows, queued, terminal, type, waitFor };
}

test("in the whole TUI a click on the button asks for the queued input to be sent now", async () => {
  const sentNow: number[] = [];
  const tui = await startBusyTui({
    sendQueuedNow: async () => {
      sentNow.push(1);
      return { kind: "interrupting" };
    },
  });
  try {
    // Enter queues as it always did: no send now.
    await tui.type("follow-up");
    assert.deepEqual(tui.queued, ["follow-up"]);
    assert.equal(sentNow.length, 0);

    const button = await tui.waitFor(QUEUED_SEND_NOW_LABEL);
    assert.ok(button, "the queue panel shows the button");
    const rowsBefore = await tui.frameRows();
    assert.ok(rowsBefore.some((line) => line.includes("follow-up")), JSON.stringify(rowsBefore));

    await act(async () => {
      await tui.terminal.mockMouse.click(button.column + 2, button.row);
      await settle();
    });
    assert.equal(sentNow.length, 1);
    // While a turn runs its status row shows the spinner and the Esc hint, so
    // the request itself is the only proof of the click here; the status of
    // a refused one is seen once the turn is over.

    // Enter keeps queueing after the click as well.
    await tui.type("another follow-up");
    assert.deepEqual(tui.queued, ["follow-up", "another follow-up"]);
  } finally {
    await tui.close();
  }
});

test("without the operation the whole TUI has no button to press", async () => {
  const tui = await startBusyTui({});
  try {
    await tui.type("follow-up");
    assert.deepEqual(tui.queued, ["follow-up"]);
    const panel = await tui.waitFor("Submitted after the next tool call.");
    assert.ok(panel, "the queue panel is shown");
    const rows = await tui.frameRows();
    assert.ok(rows.some((line) => line.includes("Queue (1)")), JSON.stringify(rows));
    assert.ok(!rows.some((line) => line.includes(QUEUED_SEND_NOW_LABEL)), JSON.stringify(rows));
  } finally {
    await tui.close();
  }
});
