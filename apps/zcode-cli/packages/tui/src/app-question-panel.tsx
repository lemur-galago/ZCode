import React from "react";
import type { QuestionPromptState } from "./app-model.js";
import { palette } from "./app-model.js";
import { truncateDisplay, wordWrappedLineCount } from "./app-terminal-width.js";
// Local patch (approval-window): the question and its options are a window that keeps the
// selected option in it; the hint stays under it.
import {
  fitBodyWindow,
  queueLabel,
  windowOutsideLabel,
  type WindowPiece,
  type WindowRow,
} from "./app-approval-window.js";
import { optionRowKey, selectedOptionRowKey } from "./app-question-state.js";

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

const QUESTION_FALLBACK_CONTENT_WIDTH = 80;
const QUESTION_MIN_CONTENT_WIDTH = 8;

type QuestionRow = WindowPiece;

/**
 * Every row keeps the height of its wrapped lines (`flexShrink: 0`): in a
 * terminal shorter than the panel its lower rows are cut off by the screen
 * edge instead of landing on each other.
 * Local patch (approval-window): with a cap on its rows the panel keeps to it:
 * the body is a window, the selected option stays in it, and the hint is cut
 * off no more.
 */
export function QuestionPanel({
  state,
  contentWidth,
  maxRows,
  queueLength,
}: {
  state: QuestionPromptState;
  contentWidth?: number;
  /** The rows the panel may take; undefined leaves it as tall as its rows. */
  maxRows?: number;
  /** The requests waiting in the queue; the first of them is the one shown. */
  queueLength?: number;
}): React.ReactElement {
  const rowWidth = normalizeQuestionContentWidth(contentWidth);
  const row = (key: string, text: string, fg: string): QuestionRow => ({
    fg,
    height: wordWrappedLineCount(text, rowWidth),
    key,
    text,
  });

  const question = state.reviewing ? undefined : state.input.questions[state.currentQuestionIndex];
  let name: string | undefined;
  let body: WindowRow[];
  let hint: QuestionRow | undefined;
  let keep: string | undefined;
  let tail = false;

  if (state.reviewing) {
    name = "Review answers";
    body = state.input.questions.map((item) =>
      row(
        `answer-${item.question}`,
        `${item.header}: ${state.answers[item.question] ?? "(not answered)"}`,
        palette.text,
      ),
    );
    hint = row("hint", "Enter submits, Tab edits, Esc declines", palette.muted);
  } else if (!question) {
    body = [];
  } else {
    name = `Question ${state.currentQuestionIndex + 1}/${state.input.questions.length}: ${question.header}`;
    if (state.editingOther) {
      // The window shows the end of the answer, where the cursor is.
      body = [
        row("question", question.question, palette.text),
        row("other", `Other: ${state.otherBuffer}`, palette.accent),
      ];
      hint = row("hint", "Type custom answer. Enter accepts, Esc cancels.", palette.muted);
      tail = true;
    } else {
      const otherValue = state.otherText[question.question];
      const selectedLabels = new Set(state.multiSelections[question.question] ?? []);
      const options = [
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
            : state.selectedOptionIndex === question.options.length,
        },
      ];
      body = [
        row("question", question.question, palette.text),
        ...options.map((option, index) =>
          row(
            optionRowKey(option.label),
            `${state.selectedOptionIndex === index ? ">" : " "} ${
              question.multiSelect
                ? option.selected
                  ? "[x]"
                  : "[ ]"
                : option.selected
                  ? "(*)"
                  : "( )"
            } ${option.label} - ${option.description}`,
            state.selectedOptionIndex === index ? palette.accent : palette.text,
          ),
        ),
      ];
      hint = row(
        "hint",
        question.multiSelect
          ? "Space toggles, Enter reviews, s skips, o edits Other, Esc declines"
          : "Enter answers, s skips, o edits Other, Esc declines",
        palette.muted,
      );
      keep = selectedOptionRowKey(state);
    }
  }

  const fitted = fitBodyWindow({
    body,
    contentWidth: rowWidth,
    maxRows,
    offset: state.bodyScroll,
    pinned: hint ? [hint] : [],
    ...(keep ? { keep } : {}),
    tail,
  });
  // The window of the body is left on the state for the keys.
  if (fitted.window) state.window = fitted.window;
  else delete state.window;
  const outside = fitted.window
    ? row("outside", truncateDisplay(windowOutsideLabel(fitted.window), rowWidth), palette.muted)
    : undefined;

  return h(
    "box",
    {
      title: name === undefined ? undefined : `${name}${queueLabel(queueLength)}`,
      style: {
        backgroundColor: palette.panel,
        border: true,
        borderColor: palette.warning,
        flexDirection: "column",
        height: fitted.height,
        marginBottom: 1,
        padding: 1,
      },
    },
    ...[...fitted.pieces, ...(outside ? [outside] : []), ...(hint ? [hint] : [])].map(
      (item) =>
        h(
          "text",
          {
            key: item.key,
            style: {
              fg: item.fg,
              flexShrink: 0,
              height: item.height,
              width: "100%",
              wrapMode: "word",
            },
          },
          item.text,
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
