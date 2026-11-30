import React from "react";
import type { QuestionPromptState } from "./app-model.js";
import { palette } from "./app-model.js";
import { wordWrappedLineCount } from "./app-terminal-width.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

// Local patch (question-panel-height): the panel is as tall as its rows. Its
// height was fixed at 10, which holds six rows inside: one line of question,
// the options, "Other" and the hint. A wrapped option, or the fourth option
// the tool allows, made Yoga squeeze the rows onto the same lines, and the
// later text covered the earlier.

// Border and padding, top and bottom. The panel is this tall plus its rows.
const QUESTION_PANEL_CHROME_ROWS = 4;
const QUESTION_FALLBACK_CONTENT_WIDTH = 80;
const QUESTION_MIN_CONTENT_WIDTH = 8;

type QuestionRow = {
  fg: string;
  height: number;
  key: string;
  text: string;
};

/**
 * Every row keeps the height of its wrapped lines (`flexShrink: 0`): in a
 * terminal shorter than the panel its lower rows are cut off by the screen
 * edge instead of landing on each other.
 */
export function QuestionPanel({
  state,
  contentWidth,
}: {
  state: QuestionPromptState;
  contentWidth?: number;
}): React.ReactElement {
  const rowWidth = normalizeQuestionContentWidth(contentWidth);
  const row = (key: string, text: string, fg: string): QuestionRow => ({
    fg,
    height: wordWrappedLineCount(text, rowWidth),
    key,
    text,
  });

  if (state.reviewing) {
    return questionPanel(
      "Review answers",
      ...state.input.questions.map((question) =>
        row(
          `answer-${question.question}`,
          `${question.header}: ${state.answers[question.question] ?? "(not answered)"}`,
          palette.text,
        ),
      ),
      row("hint", "Enter submits, Tab edits, Esc declines", palette.muted),
    );
  }

  const question = state.input.questions[state.currentQuestionIndex];
  if (!question) {
    return questionPanel(undefined);
  }

  const title = `Question ${state.currentQuestionIndex + 1}/${state.input.questions.length}: ${question.header}`;

  if (state.editingOther) {
    return questionPanel(
      title,
      row("question", question.question, palette.text),
      row("other", `Other: ${state.otherBuffer}`, palette.accent),
      row("hint", "Type custom answer. Enter accepts, Esc cancels.", palette.muted),
    );
  }

  const otherIndex = question.options.length;
  const otherValue = state.otherText[question.question];
  const selectedLabels = new Set(state.multiSelections[question.question] ?? []);
  const rows = [
    ...question.options.map((option, index) => ({
      description: option.description,
      label: option.label,
      selected: question.multiSelect
        ? selectedLabels.has(option.label)
        : state.selectedOptionIndex === index,
    })),
    {
      description: otherValue ?? "Type a custom answer",
      label: "Other",
      selected: question.multiSelect
        ? Boolean(otherValue && selectedLabels.has("Other"))
        : state.selectedOptionIndex === otherIndex,
    },
  ];

  return questionPanel(
    title,
    row("question", question.question, palette.text),
    ...rows.map((option, index) =>
      row(
        `option-${option.label}`,
        `${state.selectedOptionIndex === index ? ">" : " "} ${
          question.multiSelect ? (option.selected ? "[x]" : "[ ]") : option.selected ? "(*)" : "( )"
        } ${option.label} - ${option.description}`,
        state.selectedOptionIndex === index ? palette.accent : palette.text,
      ),
    ),
    row(
      "hint",
      question.multiSelect
        ? "Space toggles, Enter reviews, s skips, o edits Other, Esc declines"
        : "Enter answers, s skips, o edits Other, Esc declines",
      palette.muted,
    ),
  );
}

function questionPanel(title: string | undefined, ...rows: QuestionRow[]): React.ReactElement {
  return h(
    "box",
    {
      title,
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.warning,
        flexDirection: "column",
        height: QUESTION_PANEL_CHROME_ROWS + rows.reduce((sum, row) => sum + row.height, 0),
        marginBottom: 1,
        padding: 1,
      },
    },
    ...rows.map((row) =>
      h(
        "text",
        {
          key: row.key,
          style: {
            fg: row.fg,
            flexShrink: 0,
            height: row.height,
            width: "100%",
            wrapMode: "word",
          },
        },
        row.text,
      ),
    ),
  );
}

function normalizeQuestionContentWidth(contentWidth: number | undefined): number {
  if (contentWidth === undefined || !Number.isFinite(contentWidth)) {
    return QUESTION_FALLBACK_CONTENT_WIDTH;
  }
  return Math.max(QUESTION_MIN_CONTENT_WIDTH, Math.floor(contentWidth));
}
