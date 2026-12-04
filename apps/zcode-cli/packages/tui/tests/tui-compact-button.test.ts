import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { SessionEventType, type SessionEvent, type UiThemeMode } from "@zcode/contracts";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import {
  inputActiveStatusRow,
  STATUS_COMPACT_CONFIRM_LABEL,
  STATUS_COMPACT_LABEL,
} from "../src/app-input-status.js";
import { palette } from "../src/app-model.js";
import { spinnerFrame } from "../src/app-motion.js";
import {
  QUEUED_DELETE_CONFIRM_WINDOW_MS,
  QUEUED_DELETE_MIN_CONFIRM_DELAY_MS,
  type QueuedDeleteTimings,
} from "../src/app-queued-delete.js";
import {
  statusCompactClick,
  useStatusCompactConfirm,
} from "../src/app-status-compact-confirm.js";
import { displayWidth } from "../src/app-terminal-width.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Local patch (status-compact-button): the compact button closes the status
// row, right after the context badge (user asked for it at the far right).
// Local patch (status-compact-confirm): the button is a caption which takes a
// confirming click, like the delete button of a row of the queue panel. One
// click arms it: the caption asks to confirm. A click which comes at once,
// the second of a double click, changes nothing; the one after the least
// delay submits /compact. An armed button goes back on its own, and once the
// operation is gone there is nothing left to confirm.

const COPY = getZCodeCopy("en-US").tui;
const BADGE = "45.2K / 1M (5%)";
// The caption of the button, and the one it asks to confirm with.
const LABEL = STATUS_COMPACT_LABEL;
const CONFIRM_LABEL = STATUS_COMPACT_CONFIRM_LABEL;
const STATUS_OPTIONS = {
  contextUsage: { contextUsed: 45_231, contextWindow: 1_000_000 },
  model: "zai-api/GLM-5.3",
  thoughtLevel: "high",
};
const SESSION_ID = "sess_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TIMINGS: QueuedDeleteTimings = { minConfirmDelayMs: 100, windowMs: 1_000 };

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

const rowTexts = (options: Parameters<typeof inputActiveStatusRow>[2]) =>
  collectTextNodes(inputActiveStatusRow(COPY, undefined, options)).map((node) => node.text);

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;

test("the captions are the ones asked for: CMPCT, and CNFRM once the button is armed", () => {
  assert.equal(STATUS_COMPACT_LABEL, "CMPCT");
  assert.equal(STATUS_COMPACT_CONFIRM_LABEL, "CNFRM");
});

test("the compact button is the last segment, one cell after the context badge", () => {
  let clicks = 0;
  const nodes = collectTextNodes(
    inputActiveStatusRow(COPY, undefined, {
      ...STATUS_OPTIONS,
      contentWidth: 120,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
    }),
  );

  assert.deepEqual(nodes.map((node) => node.text), ["GLM-5.3", " · ", "high", "  ", BADGE, " ", LABEL]);
  // The badge and the gaps are plain text; only the button closes the row as a target.
  assert.deepEqual(
    nodes.slice(3).map((node) => typeof node.onMouseDown),
    ["undefined", "undefined", "undefined", "function"],
  );

  // The caption is in the color of accent, the one of Send now in the queue panel.
  const button = nodes[6];
  assert.deepEqual(button?.style, { fg: palette.accent, flexShrink: 0 });
  let prevented = 0;
  let stopped = 0;
  button?.onMouseDown?.({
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

test("both captions are plain text of the same width: narrow code units only, no wide pair", () => {
  // A wide glyph (an emoji) takes two cells and its second cell is only a
  // continuation of the first. IDE terminals keep such a pair under special
  // rules, and with an emoji here "missing glyph" boxes showed at the right
  // edge of the row and in the column above it in the terminal of IDEA 2026.3
  // (2026-12-04). The row ends at the edge of the frame, so the captions must
  // stay plain text.
  for (const caption of [LABEL, CONFIRM_LABEL]) {
    assert.equal(caption.length, 5);
    assert.equal(displayWidth(caption), caption.length);
    for (const character of caption) {
      const code = character.codePointAt(0) ?? 0;
      assert.ok(code <= 0xffff, `an astral character: U+${code.toString(16)}`);
      assert.equal(displayWidth(character), 1);
    }
  }
  // Armed, the row does not move: the confirming caption takes the cells of the other.
  assert.equal(displayWidth(CONFIRM_LABEL), displayWidth(LABEL));
});

test("without a click handler the row has no button, armed or not", () => {
  const badgeOnly = ["GLM-5.3", " · ", "high", "  ", BADGE];
  assert.deepEqual(rowTexts({ ...STATUS_OPTIONS, contentWidth: 120 }), badgeOnly);
  assert.deepEqual(rowTexts({ ...STATUS_OPTIONS, contentWidth: 120, statusCompactArmed: true }), badgeOnly);
});

test("before the first response of a session the button follows the model and the effort", () => {
  // No context usage yet: the badge is hidden, the usual gap separates the button.
  assert.deepEqual(
    rowTexts({
      ...STATUS_OPTIONS,
      contextUsage: undefined,
      contentWidth: 120,
      onStatusCompactMouseDown: () => undefined,
    }),
    ["GLM-5.3", " · ", "high", "  ", LABEL],
  );
});

test("a notice owns the row and the button still closes it", () => {
  const frame = spinnerFrame(0);
  const nodes = collectTextNodes(
    inputActiveStatusRow(COPY, frame, {
      ...STATUS_OPTIONS,
      // The caption with its gap takes three cells more than the sign did.
      contentWidth: 123,
      notice: { command: `zcode --resume ${SESSION_ID}`, text: "Restart to free memory:" },
      onStatusCompactMouseDown: () => undefined,
    }),
  );

  assert.deepEqual(nodes.map((node) => node.text), [
    frame,
    " ",
    COPY.input.activeStatusHint,
    "Restart to free memory:",
    " ",
    `zcode --resume ${SESSION_ID}`,
    "  ",
    BADGE,
    " ",
    LABEL,
  ]);
});

test("armed, the caption is a block of the color of danger that asks to confirm", () => {
  let clicks = 0;
  const nodes = collectTextNodes(
    inputActiveStatusRow(COPY, undefined, {
      ...STATUS_OPTIONS,
      contentWidth: 120,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
      statusCompactArmed: true,
    }),
  );

  assert.deepEqual(nodes.map((node) => node.text), ["GLM-5.3", " · ", "high", "  ", BADGE, " ", CONFIRM_LABEL]);
  // The colors of the theme differ, so the checks tell them apart.
  assert.notEqual(palette.danger, palette.accent);
  assert.notEqual(palette.danger, palette.panel);
  assert.deepEqual(nodes[6]?.style, { bg: palette.danger, fg: palette.panel, flexShrink: 0 });
  // The segments before the button are as they were.
  assert.deepEqual(nodes[4]?.style, { fg: palette.muted, flexShrink: 0 });
  // The armed button takes the click like the idle one: what it does is up to the view.
  nodes[6]?.onMouseDown?.({
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  });
  assert.equal(clicks, 1);
});

test("a rendered row ends with the caption and only its cells take the click", async () => {
  const width = 60;
  let clicks = 0;
  const view = await testRender(
    inputActiveStatusRow(COPY, undefined, {
      ...STATUS_OPTIONS,
      contentWidth: width,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
    }),
    { height: 1, width },
  );

  try {
    await act(async () => {
      await view.renderOnce();
    });
    const row = view.captureCharFrame().split("\n")[0] ?? "";
    // The caption is the last five cells of the row, one cell after the badge,
    // and every cell of the row has exactly one code unit of its own.
    assert.ok(row.endsWith(`${BADGE} ${LABEL}`), JSON.stringify(row));
    assert.equal(row.length, width);

    const click = async (column: number) => {
      await act(async () => {
        await view.mockMouse.click(column, 0);
      });
    };
    for (let column = width - LABEL.length; column < width; column += 1) {
      await click(column);
    }
    assert.equal(clicks, LABEL.length);
    // The gap and the badge next to the caption are not targets.
    for (const column of [width - LABEL.length - 1, width - LABEL.length - 2, width - 12]) {
      await click(column);
    }
    assert.equal(clicks, LABEL.length);
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});

test("the first click arms the button; the click after the least delay confirms; a late one arms again", () => {
  assert.equal(statusCompactClick(undefined, 10_000, TIMINGS), "arm");
  // The second click of a double click.
  assert.equal(statusCompactClick(10_000, 10_050, TIMINGS), "wait");
  assert.equal(statusCompactClick(10_000, 10_099, TIMINGS), "wait");
  assert.equal(statusCompactClick(10_000, 10_100, TIMINGS), "confirm");
  assert.equal(statusCompactClick(10_000, 11_000, TIMINGS), "confirm");
  // Once the time of the confirmation is over, the click starts over.
  assert.equal(statusCompactClick(10_000, 11_001, TIMINGS), "arm");
});

test("the timings are the ones of the delete button of the queue panel", () => {
  // Windows takes two clicks up to 500 ms apart for a double click.
  assert.ok(QUEUED_DELETE_MIN_CONFIRM_DELAY_MS > 500);
  assert.ok(QUEUED_DELETE_CONFIRM_WINDOW_MS >= 4 * QUEUED_DELETE_MIN_CONFIRM_DELAY_MS);
  // Without timings of its own the compact button keeps the time of the queue button.
  assert.equal(statusCompactClick(0, QUEUED_DELETE_MIN_CONFIRM_DELAY_MS - 1), "wait");
  assert.equal(statusCompactClick(0, QUEUED_DELETE_MIN_CONFIRM_DELAY_MS), "confirm");
  assert.equal(statusCompactClick(0, QUEUED_DELETE_CONFIRM_WINDOW_MS), "confirm");
  assert.equal(statusCompactClick(0, QUEUED_DELETE_CONFIRM_WINDOW_MS + 1), "arm");
});

type Operation = () => void;
type HostApi = { setOperation: (operation: Operation | undefined) => void };
type Target = { column: number; row: number };
type View = Awaited<ReturnType<typeof testRender>>;
// The width of the row of the host: the group of the test has room here.
const WIDTH = 60;

// The status row with the confirming state of the view around it: what the
// view hands to the row, and what it makes of the click.
function CompactHost({
  api,
  now,
  onConfirm,
  timings,
}: {
  api?: React.MutableRefObject<HostApi | null>;
  now?: () => number;
  onConfirm?: Operation;
  timings?: QueuedDeleteTimings;
}) {
  // The operation comes and goes the way the view takes it away: the
  // read-only state of the view, or a host without the command. The state
  // starts from a function, so it is given through an initializer: passed
  // as it is, the state would take it for one and call it at the mount.
  const [operation, setOperation] = React.useState<Operation | undefined>(() => onConfirm);
  const compact = useStatusCompactConfirm(operation, { now, timings });
  React.useImperativeHandle(api, () => ({
    // A function is an updater to the setter as well: the operation goes in
    // a closure of its own, and the test hands it over as it is.
    setOperation: (operation: Operation | undefined) => setOperation(() => operation),
  }));
  return inputActiveStatusRow(COPY, undefined, {
    ...STATUS_OPTIONS,
    contentWidth: WIDTH,
    onStatusCompactMouseDown: compact.click,
    statusCompactArmed: compact.armed,
  });
}

async function renderHost(options: {
  now?: () => number;
  onConfirm?: Operation;
  timings?: QueuedDeleteTimings;
}) {
  const api = React.createRef<HostApi>();
  const view = await testRender(
    React.createElement(CompactHost, {
      api,
      now: options.now,
      onConfirm: options.onConfirm,
      timings: options.timings,
    }),
    { height: 1, width: WIDTH },
  );
  await act(async () => {
    await view.renderOnce();
  });
  return { api, view };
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

// The cell of the first letter of a caption, on the row which has it.
const buttonAt = (rows: string[], caption: string): Target => {
  const row = rows.findIndex((line) => line.includes(caption));
  const column = rows[row]?.indexOf(caption) ?? -1;
  assert.ok(row >= 0 && column >= 0, JSON.stringify(rows));
  return { column, row };
};

const close = async (view: View) => {
  await act(async () => {
    view.renderer.destroy();
  });
};

test("one click arms the button; a click right after it submits nothing; the one after the least delay submits once", async () => {
  let now = 1_000;
  const submitted: number[] = [];
  const host = await renderHost({
    now: () => now,
    onConfirm: () => {
      submitted.push(now);
    },
    timings: TIMINGS,
  });
  try {
    const idle = buttonAt(await frame(host.view), LABEL);

    await click(host.view, idle);
    assert.deepEqual(submitted, []);
    // The same cells ask to confirm now.
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);

    // A double click: the second click comes before the least delay.
    now += TIMINGS.minConfirmDelayMs - 1;
    await click(host.view, idle);
    assert.deepEqual(submitted, []);
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);

    now += 2;
    await click(host.view, idle);
    assert.deepEqual(submitted, [now]);
    // The button is back to its caption, in the same cells.
    assert.deepEqual(buttonAt(await frame(host.view), LABEL), idle);
  } finally {
    await close(host.view);
  }
});

test("an armed button returns to its caption once its time is over, and the next click arms it again", async () => {
  const submitted: number[] = [];
  const host = await renderHost({
    onConfirm: () => {
      submitted.push(1);
    },
    timings: { minConfirmDelayMs: 50, windowMs: 300 },
  });
  try {
    const idle = buttonAt(await frame(host.view), LABEL);
    await click(host.view, idle);
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);

    await act(async () => {
      await sleep(450);
    });
    assert.deepEqual(buttonAt(await frame(host.view), LABEL), idle);

    // Well past the least delay and the window: had the button stayed armed,
    // this click would have submitted the command.
    await click(host.view, idle);
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);
    assert.deepEqual(submitted, []);
  } finally {
    await close(host.view);
  }
});

test("once the operation is gone the confirmation goes with it", async () => {
  const submitted: number[] = [];
  const host = await renderHost({
    onConfirm: () => {
      submitted.push(1);
    },
  });
  try {
    const idle = buttonAt(await frame(host.view), LABEL);
    await click(host.view, idle);
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);

    assert.ok(host.api.current);
    await act(async () => {
      host.api.current!.setOperation(undefined);
    });
    // The host keeps its row: the button is there, and it is not armed.
    assert.deepEqual(buttonAt(await frame(host.view), LABEL), idle);

    // The operation is back: the next click arms the button, it does not submit.
    await act(async () => {
      host.api.current!.setOperation(() => {
        submitted.push(2);
      });
    });
    await click(host.view, idle);
    assert.deepEqual(buttonAt(await frame(host.view), CONFIRM_LABEL), idle);
    assert.deepEqual(submitted, []);
  } finally {
    await close(host.view);
  }
});

test("without the operation the click does nothing", async () => {
  const host = await renderHost({});
  try {
    const idle = buttonAt(await frame(host.view), LABEL);
    await click(host.view, idle);
    await click(host.view, idle);
    assert.deepEqual(buttonAt(await frame(host.view), LABEL), idle);
  } finally {
    await close(host.view);
  }
});

test("in the whole TUI one click arms the button, a double click submits nothing, and the click after the least delay submits /compact", async () => {
  const width = 110;
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 24,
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
  const submitted: string[] = [];
  const options: TuiOptions = {
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async (input, submitOptions) => {
      submitted.push(input);
      if (input !== "hello") return { response: "unused" };
      // The first response of the session brings the context badge.
      await submitOptions.onEvent?.(
        sessionEvent(SessionEventType.ModelSelected, {
          contextWindow: 1_000_000,
          modelSelection: { modelId: "GLM-5.4", options: { reasoningLevel: "max" }, providerId: "zai-api" },
        }),
      );
      await submitOptions.onEvent?.(
        sessionEvent(SessionEventType.ModelComplete, {
          usage: { inputTokens: 165_000, outputTokens: 1_200, totalTokens: 166_200 },
        }),
      );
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
  const findBadgeRow = (rows: string[]) => rows.find((line) => line.includes("165K"));

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    await act(async () => {
      await terminal.mockInput.typeText("hello");
      await settle();
      await terminal.renderOnce();
    });
    await act(async () => {
      terminal.mockInput.pressEnter();
      await settle();
    });
    let row: string | undefined;
    for (let attempt = 0; attempt < 40 && !row; attempt += 1) {
      await act(async () => {
        await sleep(50);
        await terminal.renderOnce();
      });
      row = findBadgeRow(terminal.captureCharFrame().split("\n"));
    }
    assert.ok(row, "the badge row is rendered");
    const closesRow = (line: string | undefined) => {
      const column = line?.indexOf(LABEL) ?? -1;
      // The caption follows the badge, and nothing visible comes after it: the
      // composer area keeps a blank margin column at its right edge.
      return column > 0 && line?.slice(0, column).endsWith("165K / 1M (17%) ") === true && line
        .slice(column + LABEL.length)
        .trim() === "";
    };
    assert.ok(closesRow(row), JSON.stringify(row));

    // The turn ends; the row keeps the badge and the button.
    await act(async () => {
      finishTurn();
      await settle();
      await terminal.renderOnce();
    });
    const rows = await frameRows();
    const statusRow = rows.findIndex((line) => line.includes("165K"));
    assert.notEqual(statusRow, -1);
    assert.ok(closesRow(rows[statusRow]), JSON.stringify(rows[statusRow]));

    // The caption takes a confirming click. The cell before it is not a
    // target: a click there neither arms the button nor submits anything.
    const buttonColumn = rows[statusRow]?.indexOf(LABEL) ?? -1;
    assert.ok(buttonColumn > 0);
    const click = async (column: number) => {
      await act(async () => {
        await terminal.mockMouse.click(column, statusRow);
        await settle();
      });
      await frameRows();
    };
    const caption = () => {
      const line = terminal.captureCharFrame().split("\n")[statusRow] ?? "";
      return line.includes(CONFIRM_LABEL) ? CONFIRM_LABEL : line.includes(LABEL) ? LABEL : undefined;
    };
    const clicksBefore = submitted.length;
    await click(buttonColumn - 1);
    assert.equal(caption(), LABEL);
    assert.equal(submitted.length, clicksBefore);

    // A double click: the first click arms the button, the second one comes
    // at once and changes nothing.
    await click(buttonColumn);
    assert.equal(caption(), CONFIRM_LABEL);
    await click(buttonColumn + LABEL.length - 1);
    assert.equal(caption(), CONFIRM_LABEL);
    assert.equal(submitted.length, clicksBefore);

    // The click after the least delay submits /compact once, and the button
    // is back to its caption.
    await act(async () => {
      await sleep(QUEUED_DELETE_MIN_CONFIRM_DELAY_MS + 150);
    });
    await click(buttonColumn + LABEL.length - 1);
    assert.deepEqual(submitted.slice(clicksBefore), ["/compact"]);
    assert.equal(caption(), LABEL);
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

let sequenceNumber = 0;

function sessionEvent(type: SessionEventType, payload: unknown): SessionEvent {
  sequenceNumber += 1;
  return {
    id: `event-${sequenceNumber}`,
    payload,
    sequenceNumber,
    sessionId: "session-1",
    timestamp: new Date(0),
    traceId: "trace-1",
    type,
  } as SessionEvent;
}
