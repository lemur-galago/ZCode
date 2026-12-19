// Local patch (child-session-attention): the creator of a session hears from it without polling.
//
// Before the patch a session that had created another one with CreateSession learnt what came
// of it only by calling WaitSessions or ListSessions again and again, and nothing told it when
// the other session began to wait for the user. This notifier listens to the tracker of the
// roots and hands two kinds of moments to the creator: the session begins to wait (a question
// or an approval), and its turn ends. The message goes the way a finished background command
// goes: into the command queue of the runtime of the creator, which starts a turn while the
// creator is idle and steers a running one at the next tool boundary. The model sees it as a
// message; the interface does not print it.

import type { SessionAttention } from "./attention.js";
import type { TrackedSession, TrackedSessionEvent } from "./root-tracker.js";

export interface ParentNotificationTarget {
  sessionId: string;
  /** The command queue of the runtime of the creator; absent where the runtime has none. */
  enqueueNotification?: (text: string) => void;
}

export interface ParentNotifierDeps {
  /** The session that created the given one, when a session of this process did. */
  creatorOf(sessionId: string): string | undefined;
  /** The creator while it runs in this process. */
  creator(sessionId: string): ParentNotificationTarget | undefined;
  /** Whether the creator watches the session through WaitSessions now. */
  isWaitedOn(sessionId: string): boolean;
}

export function createParentNotifier(deps: ParentNotifierDeps): {
  onTrackedEvent(event: TrackedSessionEvent): void;
} {
  return {
    onTrackedEvent(event) {
      if (event.type === "change") return;
      const creatorId = deps.creatorOf(event.sessionId);
      if (!creatorId || creatorId === event.sessionId) return;
      // A creator that waits in WaitSessions gets the same moment from there.
      if (deps.isWaitedOn(event.sessionId)) return;
      const creator = deps.creator(creatorId);
      if (!creator?.enqueueNotification) return;
      creator.enqueueNotification(
        event.type === "attention"
          ? attentionText(event.session, event.attention)
          : turnEndText(event.session),
      );
    },
  };
}

export function attentionText(session: TrackedSession, attention: SessionAttention): string {
  const event = sessionEvent(
    session,
    { event: "needs_attention", attention: attention.kind },
    attention.message,
  );
  return attention.kind === "question"
    ? `${event}
A session you created waits for the user: it asked a question. The question is asked in the window of this process, where the user answers it. Tell the user about it and wait: do not answer for the user, and send nothing to that session until the answer is given.`
    : `${event}
A session you created waits for the user's approval of a tool call. The request is asked in the window of this process. Tell the user about it and wait: this notification approves nothing, and no tool decides for the user.`;
}

export function turnEndText(session: TrackedSession): string {
  const outcome = session.lastOutcome ?? "completed";
  const question = outcome === "completed" && session.lastOutcomeQuestion === true;
  const event = sessionEvent(
    session,
    { event: "turn_complete", status: outcome, ...(question ? { question: "possible" } : {}) },
    undefined,
  );
  const lead =
    outcome === "completed"
      ? "A session you created has finished its turn."
      : outcome === "interrupted"
        ? "A session you created was interrupted before its turn ended."
        : "A session you created failed in its turn.";
  const read =
    'Read its last messages with ReadSession (view: "messages") before you go on, and give the user the result.';
  const next =
    outcome === "completed"
      ? "Send the next piece of work with SendToSession when there is one; you are told again when its turn ends, so do not poll it with WaitSessions."
      : "Decide with the user whether to send the work again.";
  const caution = question
    ? " Its last text ends with a question mark: it may be waiting for an answer that nobody will give it there. If it is a question for the user, ask the user here and carry the answer over."
    : "";
  return `${event}\n${lead} ${read}${caution} ${next}`;
}

function sessionEvent(
  session: TrackedSession,
  detail: Record<string, string>,
  text: string | undefined,
): string {
  const attributes = Object.entries({
    session: session.sessionId,
    ...(session.title ? { title: session.title } : {}),
    ...detail,
  })
    .map(([name, value]) => `${name}="${escapeAttribute(value)}"`)
    .join(" ");
  return `<session-event ${attributes}>${escapeText(text)}</session-event>`;
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/gu, "&quot;");
}

function escapeText(value: string | undefined): string {
  return (value ?? "").replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}
