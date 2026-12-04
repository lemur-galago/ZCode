import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import {
  QUEUED_DELETE_CONFIRM_WINDOW_MS,
  QUEUED_DELETE_MIN_CONFIRM_DELAY_MS,
  queuedDeleteClick,
  useQueuedInputDelete,
  type QueuedDeleteTimings,
} from "../src/app-queued-delete.js";
import {
  QUEUED_DELETE_CONFIRM_LABEL,
  QUEUED_DELETE_LABEL,
  QUEUED_SEND_NOW_LABEL,
  QueuedInputPanel,
} from "../src/app-queued-inputs.js";
import { palette, type QueuedInput } from "../src/app-model.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (terminal-queue-delete): next to the Send now button of a queued
// input there is a red Delete button. One click removes nothing: the button
// turns into a block that asks to confirm, and the click that confirms has to
// come a moment later, so that a double click removes nothing. The
// confirmation is a state of the view, as the fold of the list is, and belongs
// to one queued input: once that input is gone there is nothing to confirm.

const COPY = getZCodeCopy("en-US").tui;
const QUEUED_INPUTS: QueuedInput[] = [
  { id: "pending-1", text: "first queued input" },
  { id: "pending-2", text: "second queued input" },
];
// The border and the padding of the panel take a cell on each side; the rows
// of the inputs get the rest of the width of the renderer.
const PANEL_CHROME_WIDTH = 6;
const WIDTH = 60;
const TIMINGS: QueuedDeleteTimings = { minConfirmDelayMs: 100, windowMs: 1_000 };

type TextNode = { onMouseDown?: unknown; style?: { fg?: unknown; bg?: unknown }; text: string };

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

test("the first click arms the button; the click after the least delay confirms; a late one arms again", () => {
  assert.equal(queuedDeleteClick(undefined, "pending-1", 10_000, TIMINGS), "arm");
  const armed = { id: "pending-1", armedAt: 10_000 };
  // The second click of a double click.
  assert.equal(queuedDeleteClick(armed, "pending-1", 10_050, TIMINGS), "wait");
  assert.equal(queuedDeleteClick(armed, "pending-1", 10_099, TIMINGS), "wait");
  assert.equal(queuedDeleteClick(armed, "pending-1", 10_100, TIMINGS), "remove");
  assert.equal(queuedDeleteClick(armed, "pending-1", 11_000, TIMINGS), "remove");
  // Once the time of the confirmation is over, the click starts over.
  assert.equal(queuedDeleteClick(armed, "pending-1", 11_001, TIMINGS), "arm");
});

test("a click on the button of another input arms that input; the armed one keeps its place", () => {
  const armed = { id: "pending-1", armedAt: 10_000 };
  assert.equal(queuedDeleteClick(armed, "pending-2", 10_500, TIMINGS), "arm");
  assert.equal(queuedDeleteClick(armed, "pending-2", 10_900, TIMINGS), "arm");
});

test("the least delay is longer than the double click of the system, and the confirmation outlives it several times", () => {
  // Windows takes two clicks up to 500 ms apart for a double click.
  assert.ok(QUEUED_DELETE_MIN_CONFIRM_DELAY_MS > 500);
  assert.ok(QUEUED_DELETE_CONFIRM_WINDOW_MS >= 4 * QUEUED_DELETE_MIN_CONFIRM_DELAY_MS);
});

test("without the operation, or without Send now, no row draws the delete button", () => {
  const withSendNow = collectTextNodes(
    QueuedInputPanel({
      contentWidth: WIDTH - PANEL_CHROME_WIDTH,
      copy: COPY,
      inputs: QUEUED_INPUTS,
      onSendQueuedNow: () => {},
    }),
  );
  assert.equal(withSendNow.filter((node) => node.text === QUEUED_DELETE_LABEL).length, 0);
  // The row of the buttons is the one of Send now: without it there is no
  // place for the delete button.
  const deleteOnly = collectTextNodes(
    QueuedInputPanel({
      contentWidth: WIDTH - PANEL_CHROME_WIDTH,
      copy: COPY,
      inputs: QUEUED_INPUTS,
      onDeleteQueued: () => assert.fail("no button, no click"),
    }),
  );
  assert.deepEqual(
    deleteOnly.map((node) => node.text),
    [COPY.input.queuedSubmitHint],
  );
});

type HostApi = { drop: (pendingInputId: string) => void };

function QueueHost({
  api,
  now,
  onRemove,
  onSendNow,
  timings,
  width,
}: {
  api?: React.MutableRefObject<HostApi | null>;
  now?: () => number;
  onRemove: (pendingInputId: string) => void;
  onSendNow: (pendingInputId: string) => void;
  timings?: QueuedDeleteTimings;
  width?: number;
}) {
  const [inputs, setInputs] = React.useState<QueuedInput[]>(QUEUED_INPUTS);
  const queuedDelete = useQueuedInputDelete(
    inputs,
    (pendingInputId) => {
      setInputs((current) => current.filter((input) => input.id !== pendingInputId));
      onRemove(pendingInputId);
    },
    { now, timings },
  );
  // The way an input leaves the queue on its own: it was delivered.
  React.useImperativeHandle(api, () => ({
    drop: (pendingInputId) =>
      setInputs((current) => current.filter((input) => input.id !== pendingInputId)),
  }));
  return React.createElement(QueuedInputPanel, {
    contentWidth: (width ?? WIDTH) - PANEL_CHROME_WIDTH,
    copy: COPY,
    inputs,
    onSendQueuedNow: onSendNow,
    onDeleteQueued: () => {},
    queuedDeleteArmedId: queuedDelete.armedId,
    onQueuedDeleteClick: queuedDelete.click,
  });
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type View = Awaited<ReturnType<typeof testRender>>;
type Target = { column: number; row: number };

async function renderHost(options: {
  now?: () => number;
  onRemove?: (pendingInputId: string) => void;
  onSendNow?: (pendingInputId: string) => void;
  timings?: QueuedDeleteTimings;
  width?: number;
}) {
  const removed: string[] = [];
  const sentNow: string[] = [];
  const api = React.createRef<HostApi>();
  const view = await testRender(
    React.createElement(QueueHost, {
      api,
      now: options.now,
      onRemove: (pendingInputId) => {
        removed.push(pendingInputId);
        options.onRemove?.(pendingInputId);
      },
      onSendNow: (pendingInputId) => {
        sentNow.push(pendingInputId);
        options.onSendNow?.(pendingInputId);
      },
      timings: options.timings,
      width: options.width,
    }),
    { height: 10, width: options.width ?? WIDTH },
  );
  await act(async () => {
    await view.renderOnce();
  });
  return { api, removed, sentNow, view };
}

const frame = async (view: View) => {
  await act(async () => {
    await view.renderOnce();
  });
  return view.captureCharFrame().split("\n");
};

const click = async (view: View, target: Target) => {
  await act(async () => {
    await view.mockMouse.click(target.column, target.row);
  });
};

// The row of the buttons of the input whose text is given, and where a label
// starts on it.
const buttonRow = (rows: string[], text: string) => {
  const textRow = rows.findIndex((line) => line.includes(text));
  assert.ok(textRow >= 0, JSON.stringify(rows));
  const row = textRow + 1;
  assert.ok(rows[row]!.includes(QUEUED_SEND_NOW_LABEL), JSON.stringify(rows[row]));
  return {
    column: rows[row]!.indexOf(QUEUED_SEND_NOW_LABEL),
    row,
    of: (label: string) => ({ column: rows[row]!.indexOf(label), row }),
    line: rows[row]!,
  };
};

const withRows = (line: string) => JSON.stringify(line);

// The spans of the rendered frame, with the colors the renderer drew them in.
type Span = {
  fg?: { buffer: Record<string, number> };
  bg?: { buffer: Record<string, number> };
  text: string;
};
const spansOf = (view: View) =>
  (
    (view.captureSpans() as unknown as { lines: Array<{ spans: Span[] }> }).lines ?? []
  ).flatMap((line) => line.spans);
const rgb = (color: Span["fg"]) =>
  color ? [color.buffer["0"], color.buffer["1"], color.buffer["2"]] : undefined;
const hexToRgb = (hex: string): number[] => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

test("the button is drawn in the color of danger; armed, it is a block of that color that asks to confirm", async () => {
  let now = 1_000;
  const host = await renderHost({ now: () => now });
  try {
    const texts = () => JSON.stringify(spansOf(host.view).map((span) => span.text));
    const idle = spansOf(host.view).filter((span) => span.text.includes(QUEUED_DELETE_LABEL));
    assert.equal(idle.length, 2, texts());
    for (const span of idle) {
      assert.deepEqual(rgb(span.fg), hexToRgb(palette.danger), texts());
      // Only the letters are red; the cells behind them are those of the panel.
      assert.notDeepEqual(rgb(span.bg), hexToRgb(palette.danger), texts());
    }
    // The colors of the theme differ, so the checks above tell the colors apart.
    assert.notDeepEqual(hexToRgb(palette.danger), hexToRgb(palette.accent));
    assert.notDeepEqual(hexToRgb(palette.danger), hexToRgb(palette.panel));

    await click(host.view, buttonRow(await frame(host.view), "first queued input").of(QUEUED_DELETE_LABEL));
    await frame(host.view);
    const armed = spansOf(host.view);
    const confirm = armed.find((span) => span.text.includes(QUEUED_DELETE_CONFIRM_LABEL));
    assert.ok(confirm, JSON.stringify(armed.map((span) => span.text)));
    assert.deepEqual(rgb(confirm.bg), hexToRgb(palette.danger));
    assert.deepEqual(rgb(confirm.fg), hexToRgb(palette.panel));
    // The other input keeps its own button, the way it was.
    assert.equal(
      armed.filter(
        (span) =>
          span.text.includes(QUEUED_DELETE_LABEL) &&
          rgb(span.fg) !== undefined &&
          JSON.stringify(rgb(span.fg)) === JSON.stringify(hexToRgb(palette.danger)),
      ).length,
      1,
    );
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("one click arms the button of its row; a click right after it removes nothing; the one after the least delay removes that input", async () => {
  let now = 1_000;
  const host = await renderHost({ now: () => now });
  try {
    let rows = await frame(host.view);
    const first = buttonRow(rows, "first queued input");
    const deleteLabel = first.of(QUEUED_DELETE_LABEL);
    assert.ok(deleteLabel.column > first.column + QUEUED_SEND_NOW_LABEL.length, withRows(first.line));

    await click(host.view, deleteLabel);
    rows = await frame(host.view);
    const armed = buttonRow(rows, "first queued input");
    assert.ok(armed.line.includes(QUEUED_DELETE_CONFIRM_LABEL), withRows(armed.line));
    assert.ok(!armed.line.includes(QUEUED_DELETE_LABEL), withRows(armed.line));
    // The other input is not armed.
    const second = buttonRow(rows, "second queued input");
    assert.ok(second.line.includes(QUEUED_DELETE_LABEL), withRows(second.line));
    assert.deepEqual(host.removed, []);

    // A double click: the second click comes before the least delay.
    now += QUEUED_DELETE_MIN_CONFIRM_DELAY_MS - 1;
    await click(host.view, armed.of(QUEUED_DELETE_CONFIRM_LABEL));
    assert.deepEqual(host.removed, []);
    assert.ok(
      (await frame(host.view))[armed.row]!.includes(QUEUED_DELETE_CONFIRM_LABEL),
      "the button stays armed",
    );

    now += 2;
    await click(host.view, armed.of(QUEUED_DELETE_CONFIRM_LABEL));
    assert.deepEqual(host.removed, ["pending-1"]);

    // The input is gone from the panel with its buttons; the other one stays.
    rows = await frame(host.view);
    assert.equal(rows.some((line) => line.includes("first queued input")), false, JSON.stringify(rows));
    assert.equal(rows.some((line) => line.includes(QUEUED_DELETE_CONFIRM_LABEL)), false, JSON.stringify(rows));
    assert.ok(rows.some((line) => line.includes("second queued input")), JSON.stringify(rows));
    assert.deepEqual(host.sentNow, []);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("the gap between the buttons takes no click, and Send now next to an armed button sends without removing", async () => {
  let now = 1_000;
  const host = await renderHost({ now: () => now });
  try {
    const rows = await frame(host.view);
    const first = buttonRow(rows, "first queued input");
    const deleteLabel = first.of(QUEUED_DELETE_LABEL);
    const gap = deleteLabel.column - (first.column + QUEUED_SEND_NOW_LABEL.length);
    assert.ok(gap >= 3, withRows(first.line));

    // The cells between the two buttons, and the cell right after the last
    // one, take no click.
    for (let column = first.column + QUEUED_SEND_NOW_LABEL.length; column <= deleteLabel.column + QUEUED_DELETE_LABEL.length; column += 1) {
      if (column >= deleteLabel.column && column < deleteLabel.column + QUEUED_DELETE_LABEL.length) continue;
      await click(host.view, { column, row: first.row });
    }
    assert.deepEqual(host.removed, []);
    assert.equal((await frame(host.view))[first.row]!.includes(QUEUED_DELETE_CONFIRM_LABEL), false);

    await click(host.view, deleteLabel);
    now += QUEUED_DELETE_MIN_CONFIRM_DELAY_MS + 1;
    await click(host.view, { column: first.column, row: first.row });
    assert.deepEqual(host.sentNow, ["pending-1"]);
    assert.deepEqual(host.removed, []);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("only one button is armed: a click on the button of another row moves the confirmation there", async () => {
  let now = 1_000;
  const host = await renderHost({ now: () => now });
  try {
    await click(host.view, buttonRow(await frame(host.view), "first queued input").of(QUEUED_DELETE_LABEL));
    now += QUEUED_DELETE_MIN_CONFIRM_DELAY_MS + 1;
    await click(host.view, buttonRow(await frame(host.view), "second queued input").of(QUEUED_DELETE_LABEL));

    const rows = await frame(host.view);
    const first = buttonRow(rows, "first queued input");
    const second = buttonRow(rows, "second queued input");
    assert.ok(first.line.includes(QUEUED_DELETE_LABEL), withRows(first.line));
    assert.ok(!first.line.includes(QUEUED_DELETE_CONFIRM_LABEL), withRows(first.line));
    assert.ok(second.line.includes(QUEUED_DELETE_CONFIRM_LABEL), withRows(second.line));
    assert.deepEqual(host.removed, []);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("an armed button returns to Delete once its time is over, and the next click arms it again", async () => {
  const host = await renderHost({ timings: { minConfirmDelayMs: 50, windowMs: 300 } });
  try {
    const first = buttonRow(await frame(host.view), "first queued input");
    await click(host.view, first.of(QUEUED_DELETE_LABEL));
    assert.ok((await frame(host.view))[first.row]!.includes(QUEUED_DELETE_CONFIRM_LABEL));

    await act(async () => {
      await sleep(450);
    });
    const after = await frame(host.view);
    assert.ok(after[first.row]!.includes(QUEUED_DELETE_LABEL), withRows(after[first.row]));
    assert.ok(!after[first.row]!.includes(QUEUED_DELETE_CONFIRM_LABEL), withRows(after[first.row]));

    // Well past the least delay and the window: had the button stayed armed,
    // this click would have removed the input.
    await click(host.view, first.of(QUEUED_DELETE_LABEL));
    assert.ok((await frame(host.view))[first.row]!.includes(QUEUED_DELETE_CONFIRM_LABEL));
    assert.deepEqual(host.removed, []);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("once the armed input is gone the confirmation goes with it", async () => {
  const host = await renderHost({});
  try {
    await click(host.view, buttonRow(await frame(host.view), "first queued input").of(QUEUED_DELETE_LABEL));
    assert.ok(host.api.current);
    await act(async () => {
      host.api.current!.drop("pending-1");
    });
    const rows = await frame(host.view);
    assert.equal(rows.some((line) => line.includes("first queued input")), false, JSON.stringify(rows));

    // The second input is not armed by what happened to the first one: the
    // click on its button arms it, it does not remove the input.
    await click(host.view, buttonRow(rows, "second queued input").of(QUEUED_DELETE_LABEL));
    assert.ok((await frame(host.view)).some((line) => line.includes(QUEUED_DELETE_CONFIRM_LABEL)));
    assert.deepEqual(host.removed, []);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
  }
});

test("a panel too narrow for both buttons draws Send now alone", async () => {
  // The index, Send now, the gap and the longer of the two labels need 31
  // cells of the row.
  const narrow = await renderHost({ width: 36 });
  try {
    const rows = await frame(narrow.view);
    assert.equal(rows.filter((line) => line.includes(QUEUED_SEND_NOW_LABEL)).length, 2, JSON.stringify(rows));
    assert.equal(rows.some((line) => line.includes(QUEUED_DELETE_LABEL)), false, JSON.stringify(rows));
  } finally {
    await act(async () => {
      narrow.view.renderer.destroy();
    });
  }
  const shortest = await renderHost({ width: 37 });
  try {
    const rows = await frame(shortest.view);
    const first = buttonRow(rows, "first queued input");
    const deleteLabel = first.of(QUEUED_DELETE_LABEL);
    assert.ok(deleteLabel.column >= 0, withRows(first.line));
    assert.equal(rows.filter((line) => line.includes(QUEUED_DELETE_LABEL)).length, 2, JSON.stringify(rows));
    // Nothing of the panel is painted over: the side border follows the label.
    assert.ok(first.line.length <= 37, withRows(first.line));
  } finally {
    await act(async () => {
      shortest.view.renderer.destroy();
    });
  }
});

async function startBusyTui(options: Pick<TuiOptions, "removeQueued" | "sendQueuedNow">) {
  const width = 110;
  const actEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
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
    let found: Target | undefined;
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
  const click = async (target: Target) => {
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

test("in the whole TUI one click removes nothing and the confirming click removes that queued input only", async () => {
  const removed: string[] = [];
  const tui = await startBusyTui({
    removeQueued: async (pendingInputId) => {
      removed.push(pendingInputId);
      return { kind: "removed" };
    },
    sendQueuedNow: async () => ({ kind: "interrupting" }),
  });
  try {
    await tui.type("queued alpha");
    await tui.type("queued beta");
    assert.deepEqual(tui.queued, ["queued alpha", "queued beta"]);

    const alpha = await tui.find(QUEUED_DELETE_LABEL, "queued alpha");
    assert.ok(alpha, "the queue panel shows the delete button on the row of the queued input");

    // A double click: the second click comes at once.
    await tui.click(alpha);
    await tui.click(alpha);
    assert.deepEqual(removed, []);

    const confirm = await tui.find(QUEUED_DELETE_CONFIRM_LABEL, "queued alpha");
    assert.ok(confirm, "the button of the first input asks to confirm");
    // The button of the other input did not change.
    const rowsBefore = await tui.frameRows();
    assert.ok(
      rowsBefore.some((line) => line.includes("queued beta") === false && line.includes(QUEUED_DELETE_LABEL)),
      JSON.stringify(rowsBefore),
    );

    await act(async () => {
      await sleep(QUEUED_DELETE_MIN_CONFIRM_DELAY_MS + 150);
    });
    await tui.click(confirm);
    assert.deepEqual(removed, ["pending-1"]);

    // The first input is gone from the panel; the second one keeps its row.
    const rowsAfter = await tui.frameRows();
    assert.equal(rowsAfter.some((line) => line.includes("queued alpha")), false, JSON.stringify(rowsAfter));
    assert.ok(rowsAfter.some((line) => line.includes("queued beta")), JSON.stringify(rowsAfter));
  } finally {
    await tui.close();
  }
});

test("without the operation the whole TUI has no delete button", async () => {
  const tui = await startBusyTui({});
  try {
    await tui.type("follow-up");
    assert.deepEqual(tui.queued, ["follow-up"]);
    const rows = await tui.frameRows();
    assert.ok(rows.some((line) => line.includes("follow-up")), JSON.stringify(rows));
    assert.equal(rows.some((line) => line.includes(QUEUED_DELETE_LABEL)), false, JSON.stringify(rows));
    assert.equal(rows.some((line) => line.includes(QUEUED_DELETE_CONFIRM_LABEL)), false, JSON.stringify(rows));
  } finally {
    await tui.close();
  }
});
