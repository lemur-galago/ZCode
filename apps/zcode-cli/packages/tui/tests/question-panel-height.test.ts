import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import type { AskUserQuestionInput } from "@zcode/contracts";
import { createQuestionPromptState } from "../src/app-question-state.js";
import { QuestionPanel } from "../src/app-question-panel.js";

// Local patch (question-panel-height): a long question or a wrapped option
// description made the rows of the question panel share lines - the panel had
// a fixed height, Yoga squeezed the rows into it and the later text covered
// the earlier. The panel is as tall as its rows now.

type Row = { style: Record<string, unknown>; text: string };

const input: AskUserQuestionInput = {
  questions: [
    {
      header: "Launch",
      multiSelect: false,
      options: [
        {
          description:
            "Port 7655/7654 is free, the san database on santamaster, your server is not touched. " +
            "After the fix the .lsf start takes 10-20 minutes (Synchronizing properties). " +
            "I follow start.log myself, check the answer, then stop my own server.",
          label: "Launch in SantaMaster (Recommended)",
        },
        {
          description:
            "The santaai database is the one I checked with SQL. " +
            "Stop your own WMS from the other clone first (PID 19552, ports 7653/7654).",
          label: "Santa AI once 7653 is free",
        },
        {
          description: "I leave the fix unverified by a launch. The report as is.",
          label: "Do not launch",
        },
      ],
      question: "Launch the check now?",
    },
    {
      header: "Report",
      multiSelect: false,
      options: [
        { description: "As soon as the server answers.", label: "Right away" },
        { description: "After the whole check.", label: "At the end" },
      ],
      question: "When do you report?",
    },
  ],
};

test("a wrapped option description keeps its own lines and leaves the question alone", async () => {
  const lines = await renderLines(createQuestionPromptState(input), { width: 206 });

  assert.match(lines[0] ?? "", /^┌─Question 1\/2: Launch/);
  assert.match(lines[2] ?? "", /^│ Launch the check now\? *│$/);
  assert.match(
    lines[3] ?? "",
    /^│ > \(\*\) Launch in SantaMaster \(Recommended\) - Port 7655\/7654 is free/,
  );
  assert.match(lines[4] ?? "", /^│ [^│]*then stop my own server\. *│$/);
  assert.match(lines[5] ?? "", /^│   \( \) Santa AI once 7653 is free - The santaai database/);
  assert.match(lines[6] ?? "", /^│   \( \) Do not launch - I leave the fix/);
  assert.match(lines[7] ?? "", /^│   \( \) Other - Type a custom answer *│$/);
  assert.match(lines[8] ?? "", /^│ Enter answers, s skips, o edits Other, Esc declines *│$/);
  assert.match(lines[9] ?? "", /^│ *│$/);
  assert.match(lines[10] ?? "", /^└/);
  assert.equal(lines[11]?.trim(), "");
});

test("a long question wraps onto its own lines above the options", async () => {
  const state = createQuestionPromptState(input);
  const question = state.input.questions[0];
  assert.ok(question);
  const longQuestion = {
    ...question,
    question:
      "Ports 7655/7656 are free and the N database on santamaster is not used by your servers. " +
      "After the fix the .lsf start takes 10-20 minutes (Synchronizing properties). " +
      "I follow start.log myself, check the answer, then stop my own server: launch the check now?",
  };
  state.input = { ...state.input, questions: [longQuestion, ...state.input.questions.slice(1)] };

  const lines = await renderLines(state, { width: 206 });

  assert.match(lines[2] ?? "", /^│ Ports 7655\/7656 are free and the N database/);
  assert.match(lines[3] ?? "", /^│ [^│]*launch the check now\? *│$/);
  assert.match(
    lines[4] ?? "",
    /^│ > \(\*\) Launch in SantaMaster \(Recommended\) - Port 7655\/7654 is free/,
  );
  assert.match(lines[6] ?? "", /^│   \( \) Santa AI once 7653 is free - The santaai database/);
});

test("on a narrow terminal every option still starts its own line", async () => {
  const lines = await renderLines(createQuestionPromptState(input), { width: 80 });

  assert.match(lines[2] ?? "", /^│ Launch the check now\? *│$/);
  assert.match(
    lines[3] ?? "",
    /^│ > \(\*\) Launch in SantaMaster \(Recommended\) - Port 7655\/7654 is free/,
  );
  assert.ok(
    lines
      .filter((line) => line.includes("( ) Santa AI"))
      .every((line) => line.startsWith("│   ( ) Santa AI")),
  );
  assert.ok(
    lines
      .filter((line) => line.includes("Type a custom answer"))
      .every((line) => line.startsWith("│   ( ) Other - ")),
  );
  const hintIndex = lines.findIndex((line) => line.startsWith("│ Enter answers"));
  assert.ok(hintIndex > 0);
  assert.match(lines[hintIndex + 1] ?? "", /^│ *│$/);
  assert.match(lines[hintIndex + 2] ?? "", /^└/);
});

test("in a terminal shorter than the panel the rows keep their lines", async () => {
  const lines = await renderLines(createQuestionPromptState(input), { height: 6, width: 206 });

  assert.match(lines[2] ?? "", /^│ Launch the check now\? *│$/);
  assert.match(
    lines[3] ?? "",
    /^│ > \(\*\) Launch in SantaMaster \(Recommended\) - Port 7655\/7654 is free/,
  );
  assert.match(lines[4] ?? "", /^│ [^│]*then stop my own server\. *│$/);
  assert.match(lines[5] ?? "", /^│   \( \) Santa AI once 7653 is free - The santaai database/);
  assert.deepEqual(lines.slice(6), [""]);
});

test("four one-line options leave the question its own line", async () => {
  const state = createQuestionPromptState({
    questions: [
      {
        header: "Approach",
        multiSelect: false,
        options: [
          { description: "Fast.", label: "First" },
          { description: "Safe.", label: "Second" },
          { description: "Cheap.", label: "Third" },
          { description: "Simple.", label: "Fourth" },
        ],
        question: "Which approach?",
      },
    ],
  });
  const lines = await renderLines(state, { width: 80 });

  assert.match(lines[2] ?? "", /^│ Which approach\? *│$/);
  assert.match(lines[3] ?? "", /^│ > \(\*\) First - Fast\. *│$/);
  assert.match(lines[4] ?? "", /^│   \( \) Second - Safe\. *│$/);
  assert.match(lines[5] ?? "", /^│   \( \) Third - Cheap\. *│$/);
  assert.match(lines[6] ?? "", /^│   \( \) Fourth - Simple\. *│$/);
  assert.match(lines[7] ?? "", /^│   \( \) Other - Type a custom answer *│$/);
  assert.match(lines[8] ?? "", /^│ Enter answers, s skips, o edits Other, Esc declines *│$/);
  assert.match(lines[10] ?? "", /^└/);
});

test("the panel height follows the rows in every question state", () => {
  const state = createQuestionPromptState(input);
  const rows = panelRows(QuestionPanel({ contentWidth: 40, state }));

  assert.ok(rows.length >= 6);
  for (const row of rows) {
    assert.equal(row.style.flexShrink, 0);
    assert.equal(row.style.wrapMode, "word");
    assert.equal(row.style.width, "100%");
    assert.ok((row.style.height as number) >= 1);
  }
  assert.equal(panelHeight(QuestionPanel({ contentWidth: 40, state })), 4 + rowsHeight(rows));
  const firstOption = rows.find((row) => row.text.startsWith("> (*) Launch"));
  assert.ok((firstOption?.style.height as number) > 1);

  state.editingOther = true;
  state.otherBuffer =
    "Launch it on the free ports and send me the first lines of start.log once it is up.";
  const editingPanel = QuestionPanel({ contentWidth: 40, state });
  const editing = panelRows(editingPanel);
  const other = editing.find((row) => row.text.startsWith("Other: "));
  assert.ok((other?.style.height as number) > 1);
  assert.equal(panelHeight(editingPanel), 4 + rowsHeight(editing));

  state.editingOther = false;
  state.reviewing = true;
  state.answers = { "Launch the check now?": "Launch in SantaMaster (Recommended)" };
  const reviewingPanel = QuestionPanel({ contentWidth: 40, state });
  const reviewing = panelRows(reviewingPanel);
  assert.deepEqual(
    reviewing.map((row) => row.text),
    [
      "Launch: Launch in SantaMaster (Recommended)",
      "Report: (not answered)",
      "Enter submits, Tab edits, Esc declines",
    ],
  );
  assert.equal(panelHeight(reviewingPanel), 4 + rowsHeight(reviewing));
});

function rowsHeight(rows: Row[]): number {
  return rows.reduce((sum, row) => sum + (row.style.height as number), 0);
}

function panelHeight(panel: React.ReactElement): number {
  const style = (panel.props as { style: Record<string, unknown> }).style;
  return style.height as number;
}

function panelRows(panel: React.ReactElement): Row[] {
  const children = (panel.props as { children?: unknown }).children;
  const rows: Row[] = [];
  for (const child of Array.isArray(children) ? children : [children]) {
    if (typeof child !== "object" || child === null || !("props" in child)) continue;
    const props = (
      child as React.ReactElement<{ children?: unknown; style?: Record<string, unknown> }>
    ).props;
    if (typeof props.children === "string")
      rows.push({ style: props.style ?? {}, text: props.children });
  }
  return rows;
}

async function renderLines(
  state: ReturnType<typeof createQuestionPromptState>,
  size: { height?: number; width: number },
): Promise<string[]> {
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(
      React.createElement(QuestionPanel, { contentWidth: size.width - 4, state }),
      { height: size.height ?? 30, width: size.width },
    );
    await view.renderOnce();
  });
  // React commits after the act that mounted; draw in the next one.
  await act(async () => {
    await view!.renderOnce();
  });
  return view!.captureCharFrame().split("\n");
}
