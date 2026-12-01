import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { createRoot } from "@mbears/opentui-react";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import type { QueuedInput } from "../src/app-model.js";
import { palette } from "../src/app-model.js";
import {
  QUEUED_INPUT_FOLD_ROW_ID,
  QUEUED_INPUT_LIST_ID,
  QUEUED_SEND_NOW_LABEL,
  QueuedInputPanel,
  queuedInputListMaxRows,
  queuedInputListRows,
  useQueuedInputFold,
} from "../src/app-queued-inputs.js";

// Local patch (terminal-queue-fold): the queue panel draws its first inputs
// and names the rest behind a "+ N more queued" row that was plain text. The
// row is a toggle now: a click reveals every queued input inside a window of
// its own that the mouse wheel scrolls when they do not fit it, and the next
// click folds the list again. An empty queue folds it as well.

const COPY = getZCodeCopy("en-US").tui;
const WIDTH = 70;
// The border and the padding of the panel take a cell on each side.
const PANEL_CHROME_WIDTH = 6;
const INPUTS: QueuedInput[] = ["one", "two", "three", "four", "five"].map((name, index) => ({
  id: `pending-${index + 1}`,
  text: `queued input ${name}`,
}));
const MORE = COPY.input.queuedMore(2);
const LESS = "-2 less";

const h = React.createElement;
type PanelProps = React.ComponentProps<typeof QueuedInputPanel>;
type TextNode = {
  id?: unknown;
  onMouseUp?: unknown;
  selectable?: unknown;
  style?: unknown;
  text: string;
};

const panelElement = (props: Partial<PanelProps> = {}) =>
  QueuedInputPanel({
    contentWidth: WIDTH - PANEL_CHROME_WIDTH,
    copy: COPY,
    inputs: INPUTS,
    onSendQueuedNow: () => assert.fail("no click expected"),
    ...props,
  }) as React.ReactElement<PanelProps & { style: { height: number } }>;

function textNodes(node: unknown, found: TextNode[] = []): TextNode[] {
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "object" || value === null || !("props" in value)) return;
    const element = value as { props: Record<string, unknown>; type?: unknown };
    const children = element.props.children;
    if (element.type === "text" && typeof children === "string") {
      found.push({
        id: element.props.id,
        onMouseUp: element.props.onMouseUp,
        selectable: element.props.selectable,
        style: element.props.style,
        text: children,
      });
    }
    visit(children);
  };
  visit(node);
  return found;
}

const textsOf = (node: unknown) => textNodes(node).map((text) => text.text);

type Element = { props: Record<string, unknown>; type?: unknown };

function allElements(node: unknown, found: Element[] = []): Element[] {
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "object" || value === null || !("props" in value)) return;
    const element = value as Element;
    found.push({ props: element.props, type: element.type });
    visit(element.props.children);
  };
  visit(node);
  return found;
}

const elements = (node: unknown, type: string) =>
  allElements(node).filter((element) => element.type === type);

const colorOf = (node: TextNode | undefined) => (node?.style as { fg?: unknown } | undefined)?.fg;

test("the window of the revealed list leaves the transcript and the composer their rows", () => {
  // Local patch (terminal-queue-fit): the cap follows the rows the rest of the
  // column really takes, see tui-queue-fit.test.ts; with the stock field it is
  // the rows of the terminal less 23.
  assert.equal(queuedInputListMaxRows(30), 7);
  assert.equal(queuedInputListMaxRows(50), 27);
  assert.equal(queuedInputListMaxRows(12), 3);
  // Folded: the first three inputs, a button under each, and two lines. Two
  // inputs are two texts, two buttons and one line.
  assert.equal(queuedInputListRows(5, false, 28, true), 8);
  assert.equal(queuedInputListRows(2, false, 28, true), 5);
  // Revealed: every row while they fit the window, the window once they do not.
  assert.equal(queuedInputListRows(5, true, 28, true), 14);
  assert.equal(queuedInputListRows(5, true, 8, true), 8);
  // Without the buttons an input is one row.
  assert.equal(queuedInputListRows(5, true, 28, false), 5);
});

test("the row of the hidden inputs is a clickable toggle, and stays plain text without the handler", () => {
  const plain = textNodes(panelElement()).filter((node) => node.text === MORE);
  const toggled: string[] = [];
  const stopped: string[] = [];
  const interactive = textNodes(
    panelElement({ onToggleExpansion: () => toggled.push("fold") }),
  ).filter((node) => node.text === MORE);

  assert.equal(plain.length, 1);
  assert.equal(plain[0]?.onMouseUp, undefined);
  assert.equal(colorOf(plain[0]), palette.muted);

  assert.equal(interactive.length, 1);
  assert.equal(interactive[0]?.selectable, false);
  assert.equal(interactive[0]?.id, QUEUED_INPUT_FOLD_ROW_ID);
  assert.equal(colorOf(interactive[0]), palette.accent);
  assert.ok(interactive[0]?.onMouseUp);
  (interactive[0].onMouseUp as (event: { stopPropagation: () => void }) => void)({
    stopPropagation: () => stopped.push("fold"),
  });
  assert.deepEqual(toggled, ["fold"]);
  assert.deepEqual(stopped, ["fold"]);

  // A queue that fits its three rows has no row to fold, in either state.
  const short = { inputs: INPUTS.slice(0, 3) };
  for (const expanded of [false, true]) {
    const lines = textsOf(panelElement({ ...short, expanded, onToggleExpansion: () => {} }));
    assert.equal(
      lines.some((line) => /more|less/.test(line)),
      false,
      JSON.stringify(lines),
    );
  }
});

// The positions of the rows of the inputs an element tree holds: a row carries
// the position of its input in the queue.
const rowPositions = (node: unknown) =>
  allElements(node)
    .map((element) => element.props.position)
    .filter((position): position is number => typeof position === "number");

test("revealed, the panel draws every input in a window of its own and the way back; folded, three and the row", () => {
  const folded = panelElement();
  const revealed = panelElement({ expanded: true, listMaxRows: 28, onToggleExpansion: () => {} });
  const windowed = panelElement({ expanded: true, listMaxRows: 8, onToggleExpansion: () => {} });

  assert.deepEqual(rowPositions(folded), [1, 2, 3]);
  assert.equal(elements(folded, "scrollbox").length, 0);
  assert.deepEqual(
    textsOf(folded).filter((text) => /more|less/.test(text)),
    [MORE],
  );

  assert.deepEqual(rowPositions(revealed), [1, 2, 3, 4, 5]);
  assert.deepEqual(
    textsOf(revealed).filter((text) => /more|less/.test(text)),
    [LESS],
  );
  const list = elements(revealed, "scrollbox");
  assert.equal(list.length, 1);
  assert.equal(list[0]?.props.id, QUEUED_INPUT_LIST_ID);
  assert.equal(list[0]?.props.focused, false);
  assert.deepEqual(rowPositions(list[0]), [1, 2, 3, 4, 5]);

  // The border, the hint, the rows and the fold row.
  assert.equal(folded.props.style.height, 2 + 1 + 8 + 1);
  assert.equal(revealed.props.style.height, 2 + 1 + 14 + 1);
  // A long list does not grow the panel past the window.
  assert.equal(windowed.props.style.height, 2 + 1 + 8 + 1);
  assert.equal(elements(windowed, "scrollbox")[0]?.props.style.height, 8);
  assert.deepEqual(rowPositions(windowed), [1, 2, 3, 4, 5]);
});

type HarnessApi = { setCount?: (count: number) => void };

// The panel the way the view wires it: the fold state lives above the panel,
// and the count of the inputs is the test's to change.
function QueueHarness(props: {
  api: HarnessApi;
  listMaxRows?: number;
  onSendQueuedNow?: (pendingInputId: string) => void;
}): React.ReactElement {
  const [count, setCount] = React.useState(INPUTS.length);
  const fold = useQueuedInputFold(count);
  React.useEffect(() => {
    props.api.setCount = setCount;
  }, [props.api]);
  return h(QueuedInputPanel, {
    contentWidth: WIDTH - PANEL_CHROME_WIDTH,
    copy: COPY,
    expanded: fold.expanded,
    inputs: INPUTS.slice(0, count),
    listMaxRows: props.listMaxRows,
    onSendQueuedNow: props.onSendQueuedNow,
    onToggleExpansion: fold.toggle,
  });
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;
type Target = { column: number; row: number };

async function mountQueue(
  options: { listMaxRows?: number; onSendQueuedNow?: (id: string) => void } = {},
) {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 30,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: WIDTH,
  });
  const root = createRoot(terminal.renderer);
  const api: HarnessApi = {};
  await act(async () => {
    root.render(
      h(QueueHarness, {
        api,
        listMaxRows: options.listMaxRows,
        onSendQueuedNow: options.onSendQueuedNow,
      }),
    );
    await terminal.renderOnce();
  });
  const frameRows = async () => {
    await act(async () => {
      await terminal.renderOnce();
    });
    return terminal.captureCharFrame().split("\n");
  };
  // The column and the row of a label, looked for on the row that carries the
  // given text or, like a button, on the row under it.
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
      else await settle();
    }
    return found;
  };
  const click = async (target: Target) => {
    await act(async () => {
      await terminal.mockMouse.click(target.column, target.row);
      await settle();
    });
  };
  const wheel = async (target: Target, direction: "down" | "up") => {
    await act(async () => {
      await terminal.mockMouse.scroll(target.column, target.row, direction);
      await settle();
    });
  };
  const setCount = async (count: number) => {
    await act(async () => {
      api.setCount?.(count);
      await settle();
    });
  };
  const close = async () => {
    await act(async () => {
      terminal.renderer.destroy();
    });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  };
  return { click, close, find, frameRows, setCount, wheel };
}

test("a click on the row reveals every input, and the next click folds the list again", async () => {
  const view = await mountQueue({ onSendQueuedNow: () => {} });
  try {
    let rows = await view.frameRows();
    assert.ok(
      rows.some((line) => line.includes("queued input three")),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("queued input four")),
      false,
      JSON.stringify(rows),
    );

    await view.click((await view.find(MORE)) ?? assert.fail("the panel names the hidden inputs"));
    rows = await view.frameRows();
    assert.ok(
      rows.some((line) => line.includes("queued input five")),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.filter((line) => line.includes(QUEUED_SEND_NOW_LABEL)).length,
      5,
      JSON.stringify(rows),
    );
    assert.ok(
      rows.some((line) => line.includes(LESS)),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes(MORE)),
      false,
      JSON.stringify(rows),
    );

    await view.click((await view.find(LESS)) ?? assert.fail("the panel offers the way back"));
    rows = await view.frameRows();
    assert.equal(
      rows.some((line) => line.includes("queued input four")),
      false,
      JSON.stringify(rows),
    );
    assert.ok(
      rows.some((line) => line.includes(MORE)),
      JSON.stringify(rows),
    );
  } finally {
    await view.close();
  }
});

test("a long list stays inside its window, the wheel over it scrolls the list, and a revealed button sends only its input", async () => {
  const sentNow: string[] = [];
  // Five rows: the text and the button of the first input, a line, and the
  // second input.
  const view = await mountQueue({
    listMaxRows: 5,
    onSendQueuedNow: (pendingInputId) => sentNow.push(pendingInputId),
  });
  try {
    await view.click((await view.find(MORE)) ?? assert.fail("the panel names the hidden inputs"));
    let rows = await view.frameRows();
    assert.ok(
      rows.some((line) => line.includes("queued input two")),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("queued input three")),
      false,
      JSON.stringify(rows),
    );
    // The panel did not grow: under the last row of the window come the way
    // back and the bottom border.
    const secondText = rows.findIndex((line) => line.includes("queued input two"));
    assert.ok(rows[secondText + 2]?.includes(LESS), JSON.stringify(rows));
    assert.match(rows[secondText + 3] ?? "", /^\s*[└╰][─━═]+[┘╯]\s*$/u, JSON.stringify(rows));

    const inside =
      (await view.find(QUEUED_SEND_NOW_LABEL, "queued input two")) ??
      assert.fail("a row inside the window");
    const fifthVisible = (lines: string[]) => {
      const text = lines.findIndex((line) => line.includes("queued input five"));
      return text >= 0 && (lines[text + 1]?.includes(QUEUED_SEND_NOW_LABEL) ?? false);
    };
    for (let turn = 0; turn < 40 && !fifthVisible(rows); turn += 1) {
      await view.wheel(inside, "down");
      rows = await view.frameRows();
    }
    assert.ok(fifthVisible(rows), JSON.stringify(rows));
    assert.equal(
      rows.some((line) => line.includes("queued input one")),
      false,
      JSON.stringify(rows),
    );
    // The wheel back returns to the top of the list.
    for (
      let turn = 0;
      turn < 40 && !rows.some((line) => line.includes("queued input one"));
      turn += 1
    ) {
      await view.wheel(inside, "up");
      rows = await view.frameRows();
    }
    assert.ok(
      rows.some((line) => line.includes("queued input one")),
      JSON.stringify(rows),
    );
    for (let turn = 0; turn < 40 && !fifthVisible(rows); turn += 1) {
      await view.wheel(inside, "down");
      rows = await view.frameRows();
    }
    await view.click(
      (await view.find(QUEUED_SEND_NOW_LABEL, "queued input five")) ??
        assert.fail("the fifth input has its button"),
    );
    assert.deepEqual(sentNow, ["pending-5"]);
  } finally {
    await view.close();
  }
});

test("an empty queue folds the list, so the next queue starts with its first rows", async () => {
  const view = await mountQueue({ onSendQueuedNow: () => {} });
  try {
    await view.click((await view.find(MORE)) ?? assert.fail("the panel names the hidden inputs"));
    assert.ok(
      (await view.frameRows()).some((line) => line.includes(LESS)),
      "the list is revealed",
    );

    await view.setCount(0);
    assert.equal(
      (await view.frameRows()).some((line) => line.includes("Queue (")),
      false,
      "no queue, no panel",
    );

    await view.setCount(4);
    const rows = await view.frameRows();
    assert.ok(
      rows.some((line) => line.includes(COPY.input.queuedMore(1))),
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("-1 less")),
      false,
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((line) => line.includes("queued input four")),
      false,
      JSON.stringify(rows),
    );
  } finally {
    await view.close();
  }
});
