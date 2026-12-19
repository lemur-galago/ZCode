import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@mbears/opentui-core";
import type { PermissionBrokerRequest } from "@zcode/contracts";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import { handleApprovalKey } from "../src/app-approval.js";
import { ApprovalPanel } from "../src/app-approval-panel.js";
import {
  approvalPanelMaxRows,
  fitBodyWindow,
  offsetKeepingRow,
  queueLabel,
  scrolledOffset,
  windowOutsideLabel,
  windowPositionLabel,
  wordWrappedLines,
  type BodyWindow,
} from "../src/app-approval-window.js";
import type { ApprovalPrompt } from "../src/app-model.js";
import { QuestionPanel } from "../src/app-question-panel.js";
import { createQuestionPromptState } from "../src/app-question-state.js";

// Local patch (approval-window): a long request made the panel of the approval taller than
// the terminal, and the edge of the screen cut off the decisions and the hint under them.
// The panel keeps to the rows it may take now: the request is a window that the keys move,
// the decisions and the hint stay under it, and a question keeps its selected option in it.

const row = (key: string, text: string) => ({ fg: "text", key, text });
const body = [
  row("a", "first"),
  row("b", Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n")),
  row("c", "last"),
];
const pinned = [row("help", "Up/Down choose")];

test("a text is cut into lines by the cells of a row: indentation kept, tabs as spaces", () => {
  assert.deepEqual(wordWrappedLines("one two three", 7), ["one two", "three"]);
  assert.deepEqual(wordWrappedLines("one two three", 3), ["one", "two", "thr", "ee"]);
  assert.deepEqual(wordWrappedLines("a\n\nb", 10), ["a", "", "b"]);
  assert.deepEqual(wordWrappedLines("   ", 10), [""]);
  // The indentation of a line is part of what it says: a script without it reads elsewise.
  assert.deepEqual(wordWrappedLines("    return x of the function", 12), [
    "    return x",
    "of the",
    "function",
  ]);
  assert.deepEqual(wordWrappedLines("\treturn 1", 8), ["        ", "return 1"]);
  // A character of two cells is never cut in half.
  assert.deepEqual(wordWrappedLines("日本語 テスト", 4), ["日本", "語", "テス", "ト"]);
});

test("without a cap, or with one it fits in, the body is drawn whole as it always was", () => {
  for (const maxRows of [undefined, 24, 17]) {
    const fitted = fitBodyWindow({ body, contentWidth: 80, maxRows, pinned });
    assert.equal(fitted.window, undefined);
    assert.deepEqual(
      fitted.pieces.map((piece) => [piece.key, piece.height, piece.text]),
      [["a", 1, "first"], ["b", 10, body[1].text], ["c", 1, "last"]],
    );
    assert.equal(fitted.height, 17);
  }
});

test("under a cap the body is a window: its rows come cut by lines, with what lies outside", () => {
  const fitted = fitBodyWindow({ body, contentWidth: 80, maxRows: 12, pinned });
  assert.deepEqual(fitted.window, {
    anchors: new Map([
      ["a", [0, 1]],
      ["b", [1, 11]],
      ["c", [11, 12]],
    ]),
    offset: 0,
    rows: 6,
    total: 12,
  });
  assert.deepEqual(
    fitted.pieces.map((piece) => [piece.key, piece.height, piece.text]),
    [
      ["a", 1, "first"],
      ["b", 5, "line 1\nline 2\nline 3\nline 4\nline 5"],
    ],
  );
  // The frame, a line over the window, the window and the rows under it.
  assert.equal(fitted.height, 12);
});

test("the window starts where it is asked to, as far as the body allows", () => {
  const at = (offset: number) =>
    fitBodyWindow({ body, contentWidth: 80, maxRows: 12, offset, pinned }).window?.offset;
  assert.equal(at(0), 0);
  assert.equal(at(3), 3);
  assert.equal(at(20), 6);
  assert.equal(at(-5), 0);
});

test("a row that has to be seen is brought into the window by the least move", () => {
  const keep = (key: string, offset = 0) =>
    fitBodyWindow({ body, contentWidth: 80, keep: key, maxRows: 12, offset, pinned }).window;
  // The last row lies past the window: the window goes to the end.
  assert.equal(keep("c")?.offset, 6);
  // The first row lies before a window that moved: the window comes back.
  assert.equal(keep("a", 6)?.offset, 0);
  // A row inside the window moves nothing.
  assert.equal(keep("a")?.offset, 0);
  // A row taller than the window shows its first lines.
  assert.equal(keep("b", 6)?.offset, 1);
  // A key without a row moves nothing.
  assert.equal(keep("missing", 6)?.offset, 6);
});

test("the end of the body is shown for a field, where its cursor is", () => {
  const fitted = fitBodyWindow({ body, contentWidth: 80, maxRows: 12, pinned, tail: true });
  assert.equal(fitted.window?.offset, 6);
  assert.deepEqual(
    fitted.pieces.map((piece) => [piece.key, piece.text]),
    [["b", "line 6\nline 7\nline 8\nline 9\nline 10"], ["c", "last"]],
  );
});

test("a cap with no room for a window leaves the whole panel, cut by the edge of the screen", () => {
  for (const maxRows of [7, 0, -4]) {
    const fitted = fitBodyWindow({ body, contentWidth: 80, maxRows, pinned });
    assert.equal(fitted.window, undefined, `cap ${maxRows}`);
    assert.equal(fitted.height, 17);
  }
  // Two lines of the body are a window already.
  assert.equal(fitBodyWindow({ body, contentWidth: 80, maxRows: 8, pinned }).window?.rows, 2);
});

test("the panel may take the terminal less its padding, a transcript and the margins", () => {
  assert.equal(approvalPanelMaxRows(undefined), undefined);
  assert.equal(approvalPanelMaxRows(Number.NaN), undefined);
  assert.equal(approvalPanelMaxRows(40), 28);
  assert.equal(approvalPanelMaxRows(24.9), 12);
});

test("the keys of scrolling move the window by its own height, or to its start and end", () => {
  assert.equal(scrolledOffset({ name: "pageup" }, undefined), undefined);
  const open: BodyWindow = { anchors: new Map(), offset: 3, rows: 6, total: 12 };
  assert.equal(scrolledOffset({ name: "pageup" }, open), 0);
  assert.equal(scrolledOffset({ name: "pagedown" }, open), 6);
  assert.equal(scrolledOffset({ name: "home", ctrl: true }, open), 0);
  assert.equal(scrolledOffset({ name: "end", ctrl: true }, open), 6);
  // Plain Home and End stay with the composer, as they do for the transcript.
  assert.equal(scrolledOffset({ name: "home" }, open), undefined);
  assert.equal(scrolledOffset({ name: "end" }, open), undefined);
  assert.equal(scrolledOffset({ name: "up" }, open), undefined);
  // Where PgUp means something else it is left alone.
  assert.equal(scrolledOffset({ name: "pageup" }, open, { pageUp: false }), undefined);
  assert.equal(scrolledOffset({ name: "pagedown" }, open, { pageUp: false }), 6);
  // A body that fits has nothing to scroll.
  assert.equal(scrolledOffset({ name: "pagedown" }, { ...open, total: 6 }), undefined);
});

test("the offset that keeps a row in the window moves by the least that does it", () => {
  const window: BodyWindow = {
    anchors: new Map([
      ["a", [0, 1]],
      ["b", [1, 11]],
      ["c", [11, 12]],
    ]),
    offset: 0,
    rows: 6,
    total: 12,
  };
  assert.equal(offsetKeepingRow(window, "a", 0), 0);
  assert.equal(offsetKeepingRow(window, "c", 0), 6);
  assert.equal(offsetKeepingRow({ ...window, offset: 6 }, "a", 6), 0);
  assert.equal(offsetKeepingRow({ ...window, offset: 6 }, "missing", 6), 6);
  assert.equal(offsetKeepingRow(undefined, "c", 4), 4);
  assert.equal(offsetKeepingRow(window, undefined, 4), 4);
});

test("the window says where it is, what lies outside it, and where the request is in the queue", () => {
  const window: BodyWindow = { anchors: new Map(), offset: 0, rows: 6, total: 12 };
  assert.equal(windowPositionLabel(window), "Lines 1-6 of 12");
  assert.equal(windowPositionLabel({ ...window, offset: 7 }), "Lines 8-12 of 12");
  assert.equal(windowOutsideLabel(window), "(6 more lines below)");
  assert.equal(windowOutsideLabel({ ...window, offset: 6 }), "(6 more lines above)");
  assert.equal(windowOutsideLabel({ ...window, offset: 3 }), "(3 more lines above, 3 below)");
  assert.equal(windowOutsideLabel({ ...window, offset: 1, total: 7 }), "(1 more line above)");
  assert.equal(windowOutsideLabel({ ...window, offset: 0, total: 7 }), "(1 more line below)");
  assert.equal(windowOutsideLabel({ ...window, offset: 0, total: 6 }), "");
  assert.equal(queueLabel(undefined), "");
  assert.equal(queueLabel(1), "");
  assert.equal(queueLabel(3), " (1 of 3)");
});

const WIDTH = 100;
const script = Array.from({ length: 20 }, (_, index) => `    line ${index + 1} of the script`).join(
  "\n",
);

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

async function frame(
  element: React.ReactElement,
  size: { height: number; width: number },
): Promise<string[]> {
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(element, size);
    await view.renderOnce();
  });
  // React commits after the act that mounted; draw in the next one.
  await act(async () => {
    await view!.renderOnce();
  });
  // The frame of the terminal ends with an empty line past its last row.
  const lines = view!.captureCharFrame().split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function queueHarness(initial: ApprovalPrompt[]): {
  readonly first: ApprovalPrompt;
  press: (key: { name: string; ctrl?: boolean }) => void;
} {
  let queue = initial;
  const setQueue = (update: React.SetStateAction<ApprovalPrompt[]>) => {
    queue = typeof update === "function" ? update(queue) : update;
  };
  return {
    get first() {
      const first = queue[0];
      assert.ok(first);
      return first;
    },
    press(key) {
      handleApprovalKey({ ctrl: key.ctrl, name: key.name, sequence: key.name } as KeyEvent, this.first, setQueue, () => undefined);
    },
  };
}

test("a script of twenty lines leaves the decisions and the hint on the screen, and scrolls under them", async () => {
  const harness = queueHarness([
    approvalPrompt({
      command: `python -I -X utf8 - <<"EOF"\n${script}\nEOF`,
      description: "Copy the kit and verify integrity",
    }),
  ]);
  const maxRows = approvalPanelMaxRows(30)!;
  const draw = () =>
    frame(
      React.createElement(ApprovalPanel, {
        approval: harness.first,
        contentWidth: WIDTH - 4,
        maxRows,
        queueLength: 3,
      }),
      { height: maxRows, width: WIDTH },
    );
  const trimmed = (lines: string[]) => lines.map((line) => line.trimEnd());

  let lines = trimmed(await draw());
  // The panel ends inside the terminal: its last line is its bottom border.
  assert.equal(lines.length, maxRows);
  assert.match(lines.at(-1) ?? "", /^└/);
  assert.match(lines[0] ?? "", /^┌─Approval required: Bash \(1 of 3\)/);
  const total = harness.first.window!.total;
  const rows = harness.first.window!.rows;
  assert.ok(total > rows);
  assert.match(lines[2] ?? "", /^│ Lines 1-\d+ of \d+\. PgUp\/PgDn scroll/);
  assert.match(lines[3] ?? "", /^│ Copy the kit and verify integrity/);
  // What decides is on the screen whatever the script does.
  assert.ok(lines.some((line) => line.startsWith("│   Allow once")));
  assert.ok(lines.some((line) => line.startsWith("│   Always allow in this project")));
  assert.ok(lines.some((line) => line.startsWith("│ > Deny")));
  assert.ok(lines.some((line) => line.startsWith("│ Up/Down choose, Enter confirms, Esc denies")));

  harness.press({ name: "pagedown" });
  lines = trimmed(await draw());
  assert.equal(harness.first.bodyScroll, rows);
  assert.match(lines[2] ?? "", new RegExp(`^│ Lines ${rows + 1}-\\d+ of ${total}\\.`));
  assert.ok(lines.some((line) => line.startsWith("│ > Deny")));
  assert.equal(lines.length, maxRows);

  harness.press({ name: "end", ctrl: true });
  lines = trimmed(await draw());
  assert.equal(harness.first.bodyScroll, total - rows);
  assert.match(lines[2] ?? "", new RegExp(`^│ Lines \\d+-${total} of ${total}\\.`));

  harness.press({ name: "pageup" });
  lines = trimmed(await draw());
  assert.equal(harness.first.bodyScroll, total - 2 * rows);

  harness.press({ name: "home", ctrl: true });
  await draw();
  assert.equal(harness.first.bodyScroll, 0);
});

test("Up, Down, Enter and Esc keep their meaning while the request scrolls", async () => {
  const harness = queueHarness([
    approvalPrompt({
      command: `python -I -X utf8 - <<"EOF"\n${script}\nEOF`,
      description: "Copy the kit and verify integrity",
    }),
  ]);
  const maxRows = approvalPanelMaxRows(30)!;
  const draw = () =>
    frame(
      React.createElement(ApprovalPanel, { approval: harness.first, contentWidth: WIDTH - 4, maxRows }),
      { height: maxRows, width: WIDTH },
    );
  await draw();
  harness.press({ name: "down" });
  harness.press({ name: "down" });
  assert.equal(harness.first.selectedDecision, "deny");
  harness.press({ name: "up" });
  assert.equal(harness.first.selectedDecision, "allow_project");
  harness.press({ name: "up" });
  assert.equal(harness.first.selectedDecision, "allow_once");
  // The decisions moved nothing in the window.
  assert.equal(harness.first.bodyScroll, undefined);
});

test("a short request in a tall terminal is drawn as it was, without a line over the window", async () => {
  const approval = approvalPrompt({ command: "ls -la", description: "List the directory" });
  const lines = (
    await frame(React.createElement(ApprovalPanel, { approval, contentWidth: WIDTH - 4, maxRows: 18 }), {
      height: 18,
      width: WIDTH,
    })
  ).map((line) => line.trimEnd());
  assert.equal(approval.window, undefined);
  assert.match(lines[0] ?? "", /^┌─Approval required: Bash/);
  assert.match(lines[2] ?? "", /^│ List the directory/);
  assert.match(lines[3] ?? "", /^│ ls -la/);
  assert.ok(!lines.some((line) => line.includes("Lines ")));
  assert.ok(lines.some((line) => line.startsWith("│ Up/Down choose, Enter confirms, Esc denies")));
});

const longQuestion = {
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
        {
          description:
            "First the unit of the kit on yourpharm, then the stand of the customer, and the " +
            "report names both.",
          label: "Both, one after the other",
        },
      ],
      question:
        "Launch the check now? The server of the customer is up, the kit is copied, and the check " +
        "takes about ten minutes.",
    },
  ],
};

test("a question with long options keeps the selected option and the hint on the screen", async () => {
  const state = createQuestionPromptState(longQuestion);
  const approval: ApprovalPrompt = {
    ...approvalPrompt({ command: "x" }),
    questionState: state,
  };
  let queue = [approval];
  const setQueue = (update: React.SetStateAction<ApprovalPrompt[]>) => {
    queue = typeof update === "function" ? update(queue) : update;
  };
  const press = (name: string) => {
    const first = queue[0];
    assert.ok(first);
    handleApprovalKey({ name, sequence: name } as KeyEvent, first, setQueue, () => undefined);
  };
  const maxRows = approvalPanelMaxRows(26)!;
  const draw = async () => {
    const current = queue[0].questionState!;
    const lines = (
      await frame(
        React.createElement(QuestionPanel, { contentWidth: 60, maxRows, state: current }),
        { height: maxRows, width: 64 },
      )
    ).map((line) => line.trimEnd());
    return { current, lines };
  };

  // The first question: the selected option is under the question, the hint under all.
  let { current, lines } = await draw();
  assert.ok(current.window, "the options do not fit and the body is a window");
  assert.equal(current.window?.offset, 0);
  assert.equal(lines.length, maxRows);
  assert.match(lines.at(-1) ?? "", /^└/);
  assert.match(lines[0] ?? "", /^┌─Question 1\/1: Launch/);
  assert.match(lines[2] ?? "", /^│ Launch the check now\?/);
  assert.ok(lines.some((line) => line.startsWith("│ > (*) Launch in SantaMaster")));
  assert.ok(lines.some((line) => line.startsWith("│ Enter answers, s skips, o edits Other, Esc declines")));
  assert.ok(lines.some((line) => /\(\d+ more lines? below\)/.test(line)));

  // Down to the last option: the window follows, and says what went above.
  for (let step = 0; step < 4; step += 1) press("down");
  ({ current, lines } = await draw());
  assert.equal(current.selectedOptionIndex, 4);
  assert.ok(lines.some((line) => line.startsWith("│ > (*) Other -")));
  assert.ok(lines.some((line) => /\(\d+ more lines? above\)/.test(line)));
  assert.ok(lines.some((line) => line.startsWith("│ Enter answers, s skips, o edits Other, Esc declines")));
  assert.equal(lines.length, maxRows);
  assert.ok(!lines.some((line) => line.startsWith("│ Launch the check now?")));

  // Back up: the first option is at the top of the window again.
  for (let step = 0; step < 4; step += 1) press("up");
  ({ current, lines } = await draw());
  assert.equal(current.window?.offset, 0);
  assert.ok(lines.some((line) => line.startsWith("│ > (*) Launch in SantaMaster")));
});
