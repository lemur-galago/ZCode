// Local patch (child-session-attention): what a session waits for, read off its events.
//
// A question of AskUserQuestion waits in the permission channel: the tool call starts only
// after the answer. So the event that raises the attention is PermissionRequested, and the
// kind is read off the tool name of that event. Before the patch every waiting request was
// reported as an approval, and the kind "question" showed only for the milliseconds between
// the answer and the tool result.

import {
  ASK_USER_QUESTION_TOOL_NAME,
  SessionEventType,
  type PermissionRequestedPayload,
  type SessionEvent,
} from "@zcode/contracts";

export type SessionAttention = {
  kind: "approval" | "question";
  message?: string;
  url?: string;
};

/** A line of a list or of a notification; the whole text stays in the window of the session. */
export const ATTENTION_MESSAGE_MAX_LENGTH = 100;

const INPUT_TEXT_FIELDS = ["description", "command", "file_path", "path", "url", "pattern"];

/** The attention an event raises, or undefined when the event raises none. */
export function attentionFromEvent(event: SessionEvent): SessionAttention | undefined {
  if (
    event.type !== SessionEventType.PermissionRequested &&
    event.type !== SessionEventType.WorkspaceHookReviewRequested
  )
    return undefined;
  const payload = event.payload as Partial<PermissionRequestedPayload>;
  if (event.type === SessionEventType.WorkspaceHookReviewRequested)
    return { kind: "approval", message: "Workspace hook review" };
  if (payload.toolName === ASK_USER_QUESTION_TOOL_NAME)
    return { kind: "question", message: questionText(payload.input) };
  return { kind: "approval", message: toolText(payload) };
}

/** True when the event ends the attention that an earlier event raised. */
export function isAttentionSettledEvent(event: SessionEvent): boolean {
  return (
    event.type === SessionEventType.PermissionResolved ||
    event.type === SessionEventType.PermissionDenied ||
    event.type === SessionEventType.WorkspaceHookReviewSettled ||
    event.type === SessionEventType.WorkspaceHookReviewSuperseded ||
    event.type === SessionEventType.TurnComplete ||
    event.type === SessionEventType.TurnError
  );
}

export function clipAttentionMessage(text: string | undefined): string | undefined {
  const flat = (text ?? "").replace(/\s+/gu, " ").trim();
  const points = Array.from(flat);
  if (points.length === 0) return undefined;
  if (points.length <= ATTENTION_MESSAGE_MAX_LENGTH) return flat;
  return `${points.slice(0, ATTENTION_MESSAGE_MAX_LENGTH - 1).join("")}…`;
}

/**
 * The cautious heuristic for a question asked in plain text. A turn that ends with a
 * question mark is reported as "possibly a question"; nothing else follows from it. A text
 * without a question mark is not recognized: the guess would be no better than a coin.
 */
export function endsWithQuestion(text: string | undefined): boolean {
  const paragraphs = (text ?? "")
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const last = paragraphs.at(-1);
  if (!last) return false;
  return /[?？]\s*$/.test(last.replace(/\*{1,2}|_{1,2}|`{1,3}/gu, ""));
}

function questionText(input: unknown): string | undefined {
  const questions = (input as { questions?: Array<{ question?: unknown }> } | null)?.questions;
  const first = Array.isArray(questions) ? questions[0]?.question : undefined;
  return clipAttentionMessage(typeof first === "string" ? first : undefined);
}

function toolText(payload: Partial<PermissionRequestedPayload>): string | undefined {
  const input = typeof payload.input === "object" && payload.input !== null ? payload.input : {};
  let detail: string | undefined;
  for (const field of INPUT_TEXT_FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value === "string" && value.trim()) {
      detail = value.trim();
      break;
    }
  }
  return clipAttentionMessage(
    detail ? `${payload.toolName ?? "Tool"}: ${detail}` : (payload.reason ?? payload.toolName),
  );
}
