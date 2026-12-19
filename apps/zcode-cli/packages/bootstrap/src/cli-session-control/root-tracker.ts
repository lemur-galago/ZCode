// Local patch (child-session-attention): the state of every root of the process, by session.
//
// The observations of operations answer one question: what came of the input that was sent.
// They see a turn only through the operation that started it, so a turn a background command
// of the session woke is invisible to them. This tracker looks at the session instead: it
// reads the same events and keeps, for each session, whether a turn runs, what it waits for
// and how its last turn ended. The list of sessions, the notification of the creator and the
// panel of the interface read it; nothing here drives execution.

import {
  SessionEventType,
  type SessionEvent,
  type TurnCompletePayload,
} from "@zcode/contracts";
import { attentionFromEvent, endsWithQuestion, type SessionAttention } from "./attention.js";

export type TrackedSessionState = "idle" | "running" | "needs_attention";
export type TrackedTurnOutcome = "completed" | "interrupted" | "failed";

export interface TrackedSession {
  sessionId: string;
  status: TrackedSessionState;
  /** What the session waits for, while it waits. */
  attention?: SessionAttention;
  /** The result of the turn that ended last in this process. */
  lastOutcome?: TrackedTurnOutcome;
  /** True when the text of that turn ends with a question mark (the cautious heuristic). */
  lastOutcomeQuestion?: boolean;
  /** The title as the events of the session announced it; undefined until they did. */
  title?: string;
  updatedAt: number;
}

export type TrackedSessionEvent =
  | {
      type: "attention";
      sessionId: string;
      attention: SessionAttention;
      /** The state right after the attention was raised; it carries the title, when known. */
      session: TrackedSession;
    }
  | { type: "turn_end"; sessionId: string; session: TrackedSession }
  /** Any other change of the state of a session. */
  | { type: "change"; sessionId: string };

export type TrackedSessionListener = (event: TrackedSessionEvent) => void;

const SETTLES_ATTENTION = new Set<string>([
  SessionEventType.PermissionResolved,
  SessionEventType.PermissionDenied,
  SessionEventType.WorkspaceHookReviewSettled,
  SessionEventType.WorkspaceHookReviewSuperseded,
]);

export class CliRootTracker {
  private readonly sessions = new Map<string, TrackedSession>();
  private readonly listeners = new Set<TrackedSessionListener>();
  private readonly turns = new Set<string>();
  private clock: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.clock = options.now ?? Date.now;
  }

  get(sessionId: string): TrackedSession | undefined {
    const session = this.sessions.get(sessionId);
    return session ? { ...session } : undefined;
  }

  all(): TrackedSession[] {
    return [...this.sessions.values()].map((session) => ({ ...session }));
  }

  subscribe(listener: TrackedSessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** A root joined the process: a turn may already run in it. */
  track(sessionId: string, turnActive: boolean): TrackedSession {
    const current = this.sessions.get(sessionId);
    if (current) return { ...current };
    const session: TrackedSession = {
      sessionId,
      status: turnActive ? "running" : "idle",
      updatedAt: this.clock(),
    };
    if (turnActive) this.turns.add(sessionId);
    this.sessions.set(sessionId, session);
    // Local patch (child-sessions-panel): a root joined the process - the panel lists it now.
    this.emit({ type: "change", sessionId });
    return { ...session };
  }

  forget(sessionId: string): void {
    const known = this.sessions.delete(sessionId);
    this.turns.delete(sessionId);
    // Local patch (child-sessions-panel): a root left the process.
    if (known) this.emit({ type: "change", sessionId });
  }

  onEvent(event: SessionEvent): void {
    const current = this.sessions.get(event.sessionId);
    if (!current) return;
    const payload = event.payload as Record<string, unknown>;
    const patch: Partial<TrackedSession> = { updatedAt: this.clock() };
    let raised: SessionAttention | undefined;
    let ended = false;
    switch (event.type) {
      case SessionEventType.TurnStarted:
        this.turns.add(event.sessionId);
        patch.status = current.attention ? "needs_attention" : "running";
        break;
      case SessionEventType.TurnComplete: {
        const result = (event.payload as TurnCompletePayload).resultType;
        this.turns.delete(event.sessionId);
        patch.status = "idle";
        patch.attention = undefined;
        patch.lastOutcome =
          result === "success" ? "completed" : result === "cancelled" ? "interrupted" : "failed";
        patch.lastOutcomeQuestion =
          result === "success" &&
          endsWithQuestion((event.payload as TurnCompletePayload).response);
        ended = true;
        break;
      }
      case SessionEventType.TurnError:
        this.turns.delete(event.sessionId);
        patch.status = "idle";
        patch.attention = undefined;
        patch.lastOutcome = "failed";
        patch.lastOutcomeQuestion = false;
        ended = true;
        break;
      case SessionEventType.PermissionRequested:
      case SessionEventType.WorkspaceHookReviewRequested:
        raised = attentionFromEvent(event);
        if (raised) {
          patch.status = "needs_attention";
          patch.attention = raised;
        }
        break;
      case SessionEventType.SessionTitleUpdated:
        if (typeof payload.title === "string") patch.title = payload.title;
        break;
      default:
        if (SETTLES_ATTENTION.has(event.type) && current.attention) {
          patch.status = this.turns.has(event.sessionId) ? "running" : "idle";
          patch.attention = undefined;
        } else return;
    }
    const next: TrackedSession = { ...current, ...patch };
    // An attention that is over is taken off, not kept from the previous state.
    if ("attention" in patch && patch.attention === undefined) delete next.attention;
    this.sessions.set(event.sessionId, next);
    if (raised)
      this.emit({
        type: "attention",
        sessionId: event.sessionId,
        attention: raised,
        session: { ...next },
      });
    else if (ended)
      this.emit({ type: "turn_end", sessionId: event.sessionId, session: { ...next } });
    else this.emit({ type: "change", sessionId: event.sessionId });
  }

  private emit(event: TrackedSessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
