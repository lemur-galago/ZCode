import assert from "node:assert/strict";
import test from "node:test";
import type { KeyEvent } from "@mbears/opentui-core";
import type { AskUserQuestionInput, PermissionBrokerRequest } from "@zcode/contracts";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import { handleApprovalKey } from "../src/app-approval.js";
import {
  approvalPanelMaxRows,
  approvalScrollbarTop,
  WINDOW_SCROLLBAR_ID,
} from "../src/app-approval-window.js";
import type { ApprovalPrompt } from "../src/app-model.js";
import { QuestionPanel } from "../src/app-question-panel.js";
import { createQuestionPromptState } from "../src/app-question-state.js";

// Local patch (approval-scrollbar): a question taller than its panel opened at the selected
// option, with the start of the question above the window, and in the flow of a question no key
// moved the window: PgUp and PgDn were handled for a request and for the review of the answers
// only. The first lines were out of reach. The window now opens at the first line of the
// question, the keys of scrolling move it freely, and the selected option is brought back into
// it when the selection moves.

const longQuestion: AskUserQuestionInput = {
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
        "takes about ten minutes. The report goes to the chat and to the file of the stand. " +
        [
          "Before the launch the kit is copied to the stand and the hash of every file is compared with the one of the build.",
          "The database of the stand is a copy of yesterday, so the check of the register sees the documents of that day only.",
          "During the check the server of the stand is busy: nobody can work in it, and the jobs of the scheduler wait.",
          "If the start fails, the log of the server and the tail of the output are attached to the report as they are.",
          "After the check the stand is left as it was found: the kit stays, the database is not touched again.",
          "The report names the files that changed, the lines to look at, and the commands that were run on the stand.",
        ].join(" "),
    },
  ],
};

const WIDTH = 60;
const HEIGHT = 26;

function harness(): {
  readonly approval: ApprovalPrompt;
  press: (name: string, ctrl?: boolean) => void;
} {
  const approval: ApprovalPrompt = {
    cleanup: () => undefined,
    questionState: createQuestionPromptState(longQuestion),
    reject: () => undefined,
    request: {
      input: { command: "x" },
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
    selectedDecision: "deny",
  };
  let queue = [approval];
  const setQueue = (update: React.SetStateAction<ApprovalPrompt[]>) => {
    queue = typeof update === "function" ? update(queue) : update;
  };
  return {
    get approval() {
      const first = queue[0];
      assert.ok(first);
      return first;
    },
    press(name, ctrl = false) {
      handleApprovalKey(
        { ctrl, name, sequence: name } as KeyEvent,
        this.approval,
        setQueue,
        () => undefined,
      );
    },
  };
}

async function draw(approval: ApprovalPrompt): Promise<string[]> {
  const maxRows = approvalPanelMaxRows(HEIGHT)!;
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(
      React.createElement(QuestionPanel, {
        contentWidth: WIDTH,
        maxRows,
        state: approval.questionState!,
      }),
      { height: maxRows, width: WIDTH + 4 },
    );
    await view.renderOnce();
  });
  // React commits after the act that mounted; draw in the next one.
  await act(async () => {
    await view!.renderOnce();
  });
  // The frame is read before the renderer goes: its buffer dies with it.
  const lines = view!.captureCharFrame().split("\n");
  if (lines.at(-1) === "") lines.pop();
  await act(async () => {
    view?.renderer.destroy();
  });
  return lines.map((line) => line.trimEnd());
}

test("a tall question opens at its first line, the selected option below the window", async () => {
  const question = harness();
  const lines = await draw(question.approval);
  const state = question.approval.questionState!;
  assert.ok(state.window, "the options do not fit and the body is a window");
  // The window is the top of the question; what is selected is below it, and the line under
  // the options says so.
  assert.equal(state.window.offset, 0);
  assert.match(lines[2] ?? "", /^│ Launch the check now\?/);
  assert.ok(lines.some((line) => /\(\d+ more lines? below\)/.test(line)));
  assert.ok(!lines.some((line) => /\(\d+ more lines? above/.test(line)));
  // The line says how the window is moved: a question that does not fit can be scrolled.
  assert.ok(lines.some((line) => /\(\d+ more lines? below\).*PgUp\/PgDn/.test(line)));
  assert.ok(
    lines.some((line) => line.startsWith("│ Enter answers, s skips, o edits Other, Esc declines")),
  );
});

test("PgDn, PgUp, Ctrl+Home and Ctrl+End move the window of a question, to its ends", async () => {
  const question = harness();
  await draw(question.approval);
  const state = () => question.approval.questionState!;
  const { rows, total } = state().window!;
  // The keys read the window as the panel drew it last, as in the app, where the panel is
  // drawn between two presses.
  const press = async (name: string, ctrl = false) => {
    question.press(name, ctrl);
    await draw(question.approval);
  };

  await press("pagedown");
  assert.equal(state().bodyScroll, rows);
  await press("pagedown");
  assert.equal(state().bodyScroll, 2 * rows);
  await press("end", true);
  assert.equal(state().bodyScroll, total - rows);
  // At the end the last option and Other are in the window.
  const atEnd = await draw(question.approval);
  assert.ok(atEnd.some((line) => line.startsWith("│   ( ) Other -")));
  assert.ok(atEnd.some((line) => /\(\d+ more lines? above\)/.test(line)));

  await press("pageup");
  assert.equal(state().bodyScroll, total - 2 * rows);
  await press("home", true);
  assert.equal(state().bodyScroll, 0);
  const atStart = await draw(question.approval);
  assert.ok(atStart.some((line) => /\(\d+ more lines? below\)/.test(line)));

  // The selection did not move with the window.
  assert.equal(state().selectedOptionIndex, 0);
});

test("a move of the selection brings the window back to the option it came to", async () => {
  const question = harness();
  await draw(question.approval);
  const state = () => question.approval.questionState!;

  // Far from the first option, which stays selected.
  question.press("end", true);
  let lines = await draw(question.approval);
  assert.equal(state().window?.offset, state().window!.total - state().window!.rows);
  // The first option, still selected, is above the window.
  assert.ok(!lines.some((line) => line.startsWith("│   ( ) Launch in SantaMaster")));

  // Down: the second option is selected, and the window holds it.
  question.press("down");
  lines = await draw(question.approval);
  assert.equal(state().selectedOptionIndex, 1);
  assert.ok(lines.some((line) => line.startsWith("│ > (*) Santa AI once 7653 is free")));

  // The window is free again: to the start, where no option is.
  question.press("home", true);
  lines = await draw(question.approval);
  assert.equal(state().window?.offset, 0);
  assert.ok(!lines.some((line) => line.startsWith("│ > (*)")));

  // Up from the first line: back to the first option, which is asked from the start.
  question.press("up");
  lines = await draw(question.approval);
  assert.equal(state().selectedOptionIndex, 0);
  assert.equal(state().window?.offset, 0);
  assert.match(lines[2] ?? "", /^│ Launch the check now\?/);
});

test("a digit moves the window to the option it chooses", async () => {
  const question = harness();
  await draw(question.approval);
  question.press("4");
  const lines = await draw(question.approval);
  assert.equal(question.approval.questionState?.selectedOptionIndex, 3);
  assert.ok(lines.some((line) => line.startsWith("│ > (*) Both, one after the other")));
});

test("the thumb of the question lies in the right padding of the panel", async () => {
  const question = harness();
  const maxRows = approvalPanelMaxRows(HEIGHT)!;
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(
      React.createElement(QuestionPanel, {
        contentWidth: WIDTH,
        maxRows,
        state: question.approval.questionState!,
      }),
      { height: maxRows, width: WIDTH + 4 },
    );
    await view.renderOnce();
  });
  await act(async () => {
    await view!.renderOnce();
  });
  try {
    const column = view!.renderer.root.findDescendantById(WINDOW_SCROLLBAR_ID);
    assert.ok(column, "the scrollbar of the panel");
    const panel = column.parent!;
    const { rows } = question.approval.questionState!.window!;
    // One cell wide, as tall as the rows of the window, inside the right border, over the padding.
    assert.equal(column.width, 1);
    assert.equal(column.height, rows);
    assert.equal(column.x, panel.x + panel.width - 2);
    // Under the top border: the padding, then the first row of the window.
    assert.equal(column.y, panel.y + 1 + approvalScrollbarTop(false));
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
});
