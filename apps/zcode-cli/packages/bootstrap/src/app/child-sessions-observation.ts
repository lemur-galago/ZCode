// Local patch (child-sessions-panel): the sessions a session created with CreateSession or
// ForkSession, for the panel of the interface.
//
// The link creator -> session is kept on the session row (created_by_session_id), so the list
// is read from the store and outlives the process. What the store can not tell - whether the
// session is in this process now, what it waits for and how its last turn ended - is read off
// the tracker of the roots that are live here. Sessions created before the link existed are
// found in the transcript of their creator once, and linked from what the tool said.
//
// The app owns storage and lifecycle interpretation; the interface receives a read model.
// Nothing here drives execution.

import {
  SessionEventType,
  type MessageWithParts,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
} from "@zcode/contracts";
import type { AgentRuntime } from "@zcode/core";
import { projectSessionTranscript, type SessionTranscriptMessage } from "../session-transcript.js";
import type { SubagentTranscriptSnapshot } from "./subagent-observation.js";
import type { ZCodeApp } from "./types.js";
import type { LiveSessions } from "../cli-session-control/live-sessions.js";
import type { TrackedSession } from "../cli-session-control/root-tracker.js";

/** The panel lists the sessions newest first; a turn creates a few, not thousands. */
const MAX_LISTED_CHILD_SESSIONS = 200;
const CREATOR_TOOLS = new Set(["CreateSession", "ForkSession"]);

export type ChildSessionState =
  /** A turn runs. */
  | "running"
  /** It waits for the answer of the user. */
  | "question"
  /** It waits for the approval of a tool call. */
  | "approval"
  /** The last turn of this process ended, was cut short or failed. */
  | "completed"
  | "interrupted"
  | "failed"
  /** It is in this process and no turn ended in it here yet. */
  | "idle"
  /** It is not in this process: its row alone is known. */
  | "offline";

export interface ChildSession {
  sessionId: string;
  title: string;
  state: ChildSessionState;
  /** True while the session is in this process: the window switches to it without loading it. */
  live: boolean;
  /** When the state changed last, in milliseconds. */
  updatedAt: number;
}

export interface ChildSessionsSnapshot {
  /** The sessions this session created, the one changed last first. */
  items: ChildSession[];
  /** The session that created this one, when one did: the way back after a switch to it. */
  creator?: ChildSession;
}

/** The state of a session for the panel: the tracker of a live root, or nothing for a stored one. */
export function childSessionState(tracked: TrackedSession | undefined): ChildSessionState {
  if (!tracked) return "offline";
  if (tracked.status === "needs_attention")
    return tracked.attention?.kind === "question" ? "question" : "approval";
  if (tracked.status === "running") return "running";
  switch (tracked.lastOutcome) {
    case "completed":
      return "completed";
    case "interrupted":
      return "interrupted";
    case "failed":
      return "failed";
    default:
      return "idle";
  }
}

/**
 * The ids of the sessions CreateSession and ForkSession created, read off the transcript of
 * their creator. The result of either tool is the object the control returned, with the new
 * session under `session`; a result that is not such an object is read for a session id.
 */
export function createdSessionIds(messages: readonly MessageWithParts[]): string[] {
  const ids = new Set<string>();
  for (const message of messages)
    for (const part of message.parts) {
      if (part.type !== "tool" || !CREATOR_TOOLS.has(part.tool)) continue;
      if (part.state.status !== "completed") continue;
      const id = createdSessionIdOf(part.state.output);
      if (id) ids.add(id);
    }
  return [...ids];
}

function createdSessionIdOf(output: string): string | undefined {
  try {
    const value = JSON.parse(output) as { session?: { sessionId?: unknown } } | null;
    if (typeof value?.session?.sessionId === "string") return value.session.sessionId;
  } catch {
    // Not JSON: the text of an older result names the session instead.
  }
  return output.match(/\bsess_[A-Za-z0-9_-]+/u)?.[0];
}

type ObservationDeps = {
  sessionId: SessionId;
  sessionStore: SessionStorePort;
  getRuntime: () => AgentRuntime;
  /** The live roots of the family; absent where the app has no manager of its own. */
  live?: LiveSessions;
};

/** The app owns storage and lifecycle interpretation; the TUI receives a read model. */
export function createChildSessionsObservation(deps: ObservationDeps) {
  // The sessions created before the link existed are looked for once per app.
  let known: Promise<void> | undefined;
  const linkKnown = (): Promise<void> =>
    (known ??= (async () => {
      const messages = await deps.sessionStore.messages({ sessionID: deps.sessionId });
      for (const sessionId of createdSessionIds(messages)) {
        if (sessionId === deps.sessionId) continue;
        const session = await deps.sessionStore.getSession(sessionId as SessionId);
        // The first creator known stands: a session that has one is not taken from it.
        if (!session || session.time.deleted || session.createdBySessionID) continue;
        await deps.sessionStore.updateSession({
          id: session.id,
          createdBySessionID: deps.sessionId,
        });
      }
    })().catch(() => undefined));

  return {
    async readChildSessions(): Promise<ChildSessionsSnapshot> {
      await linkKnown();
      const live = new Map(
        (deps.live?.roots() ?? []).map((root) => [root.app.sessionId, root] as const),
      );
      const view = (session: SessionInfo): ChildSession => {
        const root = live.get(session.id);
        return {
          sessionId: session.id,
          title: root?.tracked?.title || session.title,
          state: childSessionState(root?.tracked),
          live: root !== undefined,
          updatedAt: root?.tracked?.updatedAt ?? session.time.updated,
        };
      };
      const stored = await deps.sessionStore.listSessions({
        createdBy: deps.sessionId,
        limit: MAX_LISTED_CHILD_SESSIONS,
      });
      // The way back: the session this one was created from, while its row exists.
      const own = await deps.sessionStore.getSession(deps.sessionId);
      const creatorRow = own?.createdBySessionID
        ? await deps.sessionStore.getSession(own.createdBySessionID)
        : undefined;
      return {
        items: stored.map(view),
        ...(creatorRow && !creatorRow.time.deleted ? { creator: view(creatorRow) } : {}),
      };
    },
    async readChildSessionTranscript(childSessionId: string): Promise<SubagentTranscriptSnapshot> {
      const sessionId = childSessionId as SessionId;
      const child = await deps.sessionStore.getSession(sessionId);
      if (!child || child.createdBySessionID !== deps.sessionId)
        throw new Error("The session was not created from the current session.");
      return await readTranscriptSnapshot(sessionId, deps.sessionStore, deps.getRuntime());
    },
    subscribeChildSessions(listener: () => void): () => void {
      return deps.live?.subscribe(listener) ?? (() => undefined);
    },
    /** The app of the session while it is live in this process; undefined otherwise. */
    findLiveSession(sessionId: string): ZCodeApp | undefined {
      return deps.live?.roots().find((root) => root.app.sessionId === sessionId)?.app;
    },
    /** True while a session of the family must keep running: one waits, or a child is live. */
    hasLiveWork(): boolean {
      return (
        deps.live
          ?.roots()
          .some((root) =>
            root.owned
              ? true
              : root.tracked?.status === "needs_attention" ||
                root.app.runtime.hasActiveOrQueuedTurnWork(),
          ) ?? false
      );
    },
    /** The window shows this session now. */
    focusSession(): void {
      deps.live?.focus(deps.sessionId);
    },
  };
}

/** Persisted history first, then the event tail; the same shape the view of a subagent reads. */
async function readTranscriptSnapshot(
  sessionId: SessionId,
  sessionStore: SessionStorePort,
  runtime: AgentRuntime,
): Promise<SubagentTranscriptSnapshot> {
  const eventStore = runtime.getSessionEventStore();
  // For messages with a complete live stream, replay replaces persisted text instead of
  // appending it twice. Later events are admitted strictly after this watermark.
  const persisted = await sessionStore.messages({ sessionID: sessionId });
  const events = await eventStore.getEvents(sessionId);
  const replayMessageIds = new Set<string>();
  for (const event of events) {
    const payload = event.payload as Record<string, unknown>;
    if (
      event.type === SessionEventType.ModelStreaming &&
      payload.kind === "start" &&
      typeof payload.assistantMessageId === "string"
    ) {
      replayMessageIds.add(payload.assistantMessageId);
    }
  }
  const messages: Array<SessionTranscriptMessage & { id?: string }> = persisted.flatMap((message) =>
    replayMessageIds.has(message.info.id)
      ? [{ id: message.info.id, content: "", role: "agent" as const }]
      : projectSessionTranscript([message]).map((projected) => ({
          ...projected,
          id: message.info.id,
        })),
  );
  return {
    sessionId,
    messages,
    events,
    replayMessageIds: [...replayMessageIds],
    sequenceNumber: events.at(-1)?.sequenceNumber ?? 0,
  };
}
