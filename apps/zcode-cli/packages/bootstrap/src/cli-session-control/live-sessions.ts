// Local patch (child-sessions-panel): the live roots of a process family, and the link of a
// session to the session that created it.
//
// One manager serves the main session of the window and the roots it created; every app of
// the family holds the same control object through its session-control binding. The registry
// below is keyed by that object, so any app of the family - the main one, or a child the
// window was switched to - finds the live roots without the manager being passed around.
//
// The link itself is a column of the session row (created_by_session_id): it outlives the
// process, and the list of the sessions a session created is read from the store.

import type { SessionId, SessionStorePort } from "@zcode/contracts";
import type { ZCodeApp } from "../app/types.js";
import type { TrackedSession } from "./root-tracker.js";

export interface LiveRoot {
  app: ZCodeApp;
  /** True for a root the manager created and closes itself; the main session is borrowed. */
  owned: boolean;
  /** The state of the root as the tracker knows it. */
  tracked?: TrackedSession;
}

export interface LiveSessions {
  /** The roots of the family that are in the process now. */
  roots(): LiveRoot[];
  /** Calls the listener when a root joins or leaves, and when the state of one changes. */
  subscribe(listener: () => void): () => void;
  /** The window shows this root now: the roots created from now on start in its mode. */
  focus(sessionId: string): void;
}

const registry = new WeakMap<object, LiveSessions>();

export function registerLiveSessions(control: unknown, sessions: LiveSessions): void {
  if (typeof control !== "object" || control === null) return;
  registry.set(control, sessions);
}

export function liveSessionsOf(control: unknown): LiveSessions | undefined {
  return typeof control === "object" && control !== null ? registry.get(control) : undefined;
}

/**
 * Writes who created the session. Best effort: the panel of the interface is the only reader,
 * so a store that refuses the write must not fail the creation of the session.
 */
export async function linkCreator(
  sessionStore: Pick<SessionStorePort, "updateSession">,
  sessionId: SessionId,
  creator: string,
): Promise<void> {
  try {
    await sessionStore.updateSession({ id: sessionId, createdBySessionID: creator as SessionId });
  } catch {
    // The row is not there yet, or the store refused: the session lives without a creator.
  }
}
