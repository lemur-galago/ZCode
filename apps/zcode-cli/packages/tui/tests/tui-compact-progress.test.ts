// Local patch (compact-progress).
import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import {
  COMPACT_PROCESSING_LABEL,
  compactElapsedSeconds,
  compactRowLines,
} from "../src/app-compact-timeline.js";
import { compactTimelineRowFrame, MessageRow } from "../src/app-transcript-components.js";
import type { Message, TimelineMessage } from "../src/app-model.js";
import { LIGHT_TUI_THEME } from "../src/theme/index.js";

// Local patch (compact-progress): a compaction is a call of the model which
// takes a minute and a half, and the row of the transcript stayed the same
// line from the click to the end. Now the row counts its seconds under the
// opening separator, in accent while it runs, and a second separator closes
// it with the size of the context before and after.

const COMPACT = getZCodeCopy("en-US").tui.transcript.compact;
const WIDTH = 80;
// The moments and the sizes of a real compaction: 91 seconds, 399K to 18K.
const STARTED_AT = 1_796_400_408_704;
const ENDED_AT = STARTED_AT + 91_359;
const RESULT = "Context compressed · 399K to 18K";

type Facts = Partial<
  Pick<
    TimelineMessage,
    | "attempt"
    | "command"
    | "endedAt"
    | "maxAttempts"
    | "postCompactTokenCount"
    | "preCompactTokenCount"
    | "startedAt"
  >
>;

const timeline = (status: TimelineMessage["status"], facts: Facts = {}): TimelineMessage => ({
  operationId: "cmp-1",
  status,
  type: "context_compaction",
  ...facts,
});

const lines = (message: TimelineMessage, seconds?: number, width = WIDTH) =>
  compactRowLines(message, COMPACT, { seconds, width });

/** The label of a separator: what stands between its dashes. */
const betweenDashes = (line: string) => /^-+ (.*?) -+$/u.exec(line)?.[1];

test("while it runs the row counts its seconds under the opening separator", () => {
  const [head, processing, extra] = lines(timeline("started", { startedAt: STARTED_AT }), 12);

  assert.equal(betweenDashes(head?.text ?? ""), "Compressing context");
  assert.equal(head?.color, "accent");
  // The caption is the one asked for, in the color of accent.
  assert.equal(processing?.text, "Processing... 12s");
  assert.equal(processing?.color, "accent");
  assert.equal(extra, undefined);
});

test("before the moment of the click is known the caption is Processing... alone", () => {
  const [, processing] = lines(timeline("started"), undefined);

  assert.equal(COMPACT_PROCESSING_LABEL, "Processing...");
  assert.equal(processing?.text, "Processing...");
  assert.equal(processing?.color, "accent");
});

test("a finished row is closed by a separator with the size of the context on each side", () => {
  const [head, processing, tail, extra] = lines(
    timeline("completed", {
      endedAt: ENDED_AT,
      postCompactTokenCount: 18_418,
      preCompactTokenCount: 399_270,
      startedAt: STARTED_AT,
    }),
    91,
  );

  assert.equal(betweenDashes(head?.text ?? ""), "Compressing context");
  // The count stays on the row: the length of the run is not lost.
  assert.equal(processing?.text, "Processing... 91s");
  assert.equal(betweenDashes(tail?.text ?? ""), RESULT);
  assert.deepEqual([head, processing, tail].map((line) => line?.color), [
    "muted",
    "muted",
    "muted",
  ]);
  assert.equal(extra, undefined);
});

test("a row without the sizes closes with its label alone", () => {
  const [head, tail, extra] = lines(timeline("completed"), undefined);

  assert.equal(betweenDashes(head?.text ?? ""), "Compressing context");
  assert.equal(betweenDashes(tail?.text ?? ""), "Context compressed");
  // Without the moment the operation began there is no count to show.
  assert.equal(extra, undefined);
});

test("the sizes leave the line when the line has no room for them", () => {
  const compacted = timeline("completed", {
    endedAt: ENDED_AT,
    postCompactTokenCount: 18_418,
    preCompactTokenCount: 399_270,
    startedAt: STARTED_AT,
  });

  for (const width of [200, 80, 44]) {
    const [head, , tail] = lines(compacted, 91, width);
    assert.equal(betweenDashes(tail?.text ?? ""), RESULT, `width ${width}`);
    for (const line of [head, tail]) {
      // A cell of padding on each side of the row.
      assert.ok(line !== undefined && line.text.length + 2 <= width, `width ${width}`);
    }
  }
  // Below that the label alone keeps its dashes; the opening separator asks
  // for 31 cells, so the check of the width stops at 40.
  for (const width of [43, 42, 40]) {
    const [head, , tail] = lines(compacted, 91, width);
    assert.equal(betweenDashes(tail?.text ?? ""), "Context compressed", `width ${width}`);
    for (const line of [head, tail]) {
      assert.ok(line !== undefined && line.text.length + 2 <= width, `width ${width}`);
    }
  }
});

test("nothing to compress is one line, as it was", () => {
  const [head, extra] = lines(timeline("skipped"), undefined);

  assert.equal(betweenDashes(head?.text ?? ""), "Context is up to date; no compression needed");
  assert.equal(head?.color, "muted");
  assert.equal(extra, undefined);
});

test("a failure closes the row with the way to retry, in warning", () => {
  const [head, processing, tail, extra] = lines(
    timeline("failed", {
      command: "/compact",
      endedAt: STARTED_AT + 3_400,
      startedAt: STARTED_AT,
    }),
    3,
  );

  assert.equal(betweenDashes(head?.text ?? ""), "Compressing context");
  assert.equal(processing?.text, "Processing... 3s");
  assert.equal(
    betweenDashes(tail?.text ?? ""),
    "Context compression failed | Ctrl-R to retry /compact",
  );
  assert.deepEqual([head, processing, tail].map((line) => line?.color), [
    "muted",
    "muted",
    "warning",
  ]);
  assert.equal(extra, undefined);
});

test("a failure on a retry keeps the label of the retry it failed on", () => {
  const [running] = lines(timeline("retrying", { attempt: 2, maxAttempts: 3 }), 40);
  assert.equal(betweenDashes(running?.text ?? ""), "Retrying context compression (2/3)");
  assert.equal(running?.color, "accent");

  const [head, , tail] = lines(
    timeline("failed", { attempt: 3, command: "/compact", maxAttempts: 3 }),
    95,
  );
  assert.equal(betweenDashes(head?.text ?? ""), "Retrying context compression (3/3)");
  assert.equal(
    betweenDashes(tail?.text ?? ""),
    "Context compression failed | Ctrl-R to retry /compact",
  );
  assert.equal(tail?.color, "warning");
});

test("the seconds of a row: a running one counts to the moment, a finished one to its end", () => {
  // Whole seconds, dropped rather than rounded up.
  assert.equal(compactElapsedSeconds(timeline("started", { startedAt: 1_000 }), 13_999), 12);
  assert.equal(compactElapsedSeconds(timeline("retrying", { startedAt: 1_000 }), 14_000), 13);
  assert.equal(
    compactElapsedSeconds(
      timeline("completed", { endedAt: 92_359, startedAt: 1_000 }),
      10_000_000,
    ),
    91,
  );
  // Without the moment the operation began nothing is counted; a finished
  // row without its end is not counted either.
  assert.equal(compactElapsedSeconds(timeline("started"), 10_000_000), undefined);
  assert.equal(
    compactElapsedSeconds(timeline("completed", { startedAt: 1_000 }), 10_000_000),
    undefined,
  );
  // A clock which went back does not count below zero.
  assert.equal(compactElapsedSeconds(timeline("started", { startedAt: 5_000 }), 1_000), 0);
});

test("the sizes are written to the whole unit, the way the status row writes them", () => {
  const result = (before: number, after: number) => {
    const all = lines(
      timeline("completed", {
        endedAt: ENDED_AT,
        postCompactTokenCount: after,
        preCompactTokenCount: before,
        startedAt: STARTED_AT,
      }),
      91,
    );
    return betweenDashes(all[all.length - 1]?.text ?? "");
  };

  assert.equal(result(399_270, 18_418), "Context compressed · 399K to 18K");
  assert.equal(result(999_499, 999_500), "Context compressed · 999K to 1M");
  assert.equal(result(1_234_567, 850), "Context compressed · 1.2M to 850");
});

type TextNode = { fg: unknown; text: string };

function textNodes(node: unknown): TextNode[] {
  if (Array.isArray(node)) return node.flatMap(textNodes);
  if (typeof node !== "object" || node === null || !("props" in node)) return [];
  const element = node as { props: { children?: unknown; style?: { fg?: unknown } }; type?: unknown };
  const current =
    element.type === "text" && typeof element.props.children === "string"
      ? [{ fg: element.props.style?.fg, text: element.props.children }]
      : [];
  return [...current, ...textNodes(element.props.children)];
}

test("each line of the frame is drawn in the color of its state", () => {
  const frame = compactTimelineRowFrame(
    [
      { color: "muted", key: "head", text: "---- Compressing context ----" },
      { color: "accent", key: "processing", text: "Processing... 12s" },
      { color: "warning", key: "tail", text: "-- Context compression failed --" },
    ],
    LIGHT_TUI_THEME,
  );
  const nodes = textNodes(frame);

  assert.deepEqual(
    nodes.map((node) => node.text),
    ["---- Compressing context ----", "Processing... 12s", "-- Context compression failed --"],
  );
  assert.deepEqual(
    nodes.map((node) => node.fg),
    [LIGHT_TUI_THEME.textMuted, LIGHT_TUI_THEME.accent, LIGHT_TUI_THEME.warning],
  );
});

type HostApi = { show: (message: Message) => void };

// The row behind a state the test changes: the way the transcript replaces
// the row of a compaction when the next event of the operation comes.
function RowHost({
  api,
  initial,
}: {
  api: React.MutableRefObject<HostApi | null>;
  initial: Message;
}) {
  const [message, setMessage] = React.useState<Message | undefined>(() => initial);
  React.useImperativeHandle(api, () => ({
    // A function is an updater to the setter as well: the message goes in a
    // closure of its own.
    show: (next: Message) => setMessage(() => next),
  }));
  return message === undefined
    ? null
    : React.createElement(MessageRow, { index: 0, message, terminalWidth: WIDTH, theme: LIGHT_TUI_THEME });
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("a running row counts on its own, and the count stops once the row is over", async () => {
  const startedAt = Date.now() - 1_200;
  const api = React.createRef<HostApi>();
  const view = await testRender(
    React.createElement(RowHost, {
      api,
      initial: {
        content: "",
        role: "timeline",
        timeline: timeline("started", { preCompactTokenCount: 399_270, startedAt }),
      },
    }),
    { height: 6, width: WIDTH },
  );
  // The lines of the frame without the padding of the terminal.
  const frame = () => view.captureCharFrame().split("\n").map((line) => line.trim());
  const secondsShown = () => {
    const match = /^Processing\.\.\. (\d+)s$/u.exec(frame()[1] ?? "");
    return match === null ? undefined : Number(match[1]);
  };
  // The count of the row advances on its own timer, and a new message comes
  // as an update of the state. Both land when the scope they happen in ends,
  // so the frame which shows them is drawn in a scope of its own.
  const wait = async (ms: number) => {
    await act(async () => {
      await sleep(ms);
    });
    await act(async () => {
      await view.renderOnce();
    });
  };
  const show = async (message: Message) => {
    await act(async () => {
      api.current?.show(message);
    });
    await act(async () => {
      await view.renderOnce();
    });
  };

  try {
    await act(async () => {
      await view.renderOnce();
      await settle();
    });
    let rows = frame();
    assert.equal(betweenDashes(rows[0] ?? ""), "Compressing context", JSON.stringify(rows));
    const first = secondsShown();
    assert.notEqual(first, undefined, JSON.stringify(rows));

    // A second later the row has drawn the next second by itself.
    await wait(1_100);
    const later = secondsShown();
    assert.ok(
      first !== undefined && later !== undefined && later > first,
      `${String(first)} then ${String(later)}`,
    );

    // The event which closes the operation: the count is the length of the
    // whole run, and the separator of the result follows it.
    await show({
      content: "",
      id: "cmp-1",
      role: "timeline",
      timeline: timeline("completed", {
        endedAt: startedAt + 91_359,
        postCompactTokenCount: 18_418,
        preCompactTokenCount: 399_270,
        startedAt,
      }),
    });
    rows = frame();
    assert.equal(rows[1], "Processing... 91s", JSON.stringify(rows));
    assert.equal(betweenDashes(rows[2] ?? ""), RESULT, JSON.stringify(rows));

    // The row is over: a second later the count is where it stopped.
    await wait(1_200);
    rows = frame();
    assert.equal(rows[1], "Processing... 91s", JSON.stringify(rows));
    assert.equal(betweenDashes(rows[2] ?? ""), RESULT, JSON.stringify(rows));
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});
