// Local patch (child-sessions-panel): the sessions the current session created, in the sidebar.
//
// A session that created other sessions with CreateSession, or forked one, lists them under the
// subagents: title, state and the time of the last change, live while they change. A click shows
// the transcript of the session read-only, as a subagent is shown, and offers to switch the
// window to it: /resume of a session that is live in this process takes its app as it is.
//
// The section and its view share one selection with the subagents. The app knows one read-only
// view and gates its keys on one `selected`; this controller hands it a session in the shape of
// an item of the subagents (subagentType "session"), so the gates, the back key and the switch
// of the view serve both without a change each.

import React from "react";
import type { TuiChildSession, TuiChildSessionState, TuiOptions } from "./types.js";
import { useSubagents, type SubagentItem, type SubagentsController } from "./app-subagents.js";
import { hydrateSubagentTranscript, type SubagentTranscript } from "./app-subagent-transcript.js";

/** The subagentType of the item that stands for a session in the one read-only selection. */
export const SESSION_ITEM_TYPE = "session";
/** Changes come in bursts - a turn that starts and streams: one reading serves them all. */
const REFRESH_DELAY_MS = 150;
/** Without a subscription the list is read again now and then. */
const LIST_POLL_MS = 5_000;
/** The transcript of a session whose turn runs is read again while it is shown: the events of
 * another root are not in the stream of the window. */
const TRANSCRIPT_POLL_MS = 2_000;
// Local patch (panel-memo): one empty list for as long as there are no sessions - a new array
// on every start of the hook would draw the sidebar again for nothing.
const NO_ITEMS: TuiChildSession[] = [];

// The texts of the section. The interface of the CLI is English; they sit together here.
export const SESSIONS_COPY = {
  title: "Sessions",
  empty: "No sessions created yet.",
  back: "← Main conversation",
  readonly: "Read-only · Esc to return, Enter to switch to the session",
  loading: "Loading the session transcript...",
  listUnavailable: "Session list unavailable.",
  transcriptUnavailable: "Session transcript unavailable.",
  retry: "Retry",
  switchTo: "Switch to this session",
  /** Shown when the main conversation asks for something while the session is viewed. */
  pendingMain: "Main conversation needs your input — return to respond",
  state: {
    running: "running",
    question: "waits for an answer",
    approval: "waits for approval",
    completed: "turn ended",
    interrupted: "interrupted",
    failed: "failed",
    idle: "idle",
    offline: "not in this process",
  } as Record<TuiChildSessionState, string>,
} as const;

const ITEM_STATUS: Record<TuiChildSessionState, SubagentItem["status"]> = {
  running: "running",
  question: "waiting",
  approval: "waiting",
  completed: "success",
  interrupted: "cancelled",
  failed: "failed",
  idle: "waiting",
  offline: "lost",
};

/** The session as an item of the one read-only selection of the app. */
export function sessionItem(session: TuiChildSession): SubagentItem {
  return {
    childSessionId: session.sessionId,
    subagentType: SESSION_ITEM_TYPE,
    title: session.title,
    status: ITEM_STATUS[session.state],
  } as SubagentItem;
}

export function isSessionItem(item: SubagentItem | undefined): boolean {
  return item?.subagentType === SESSION_ITEM_TYPE;
}

/** "Sessions (3) · 1 question · 1 approval": what waits follows the total. */
export function sessionsTitle(items: readonly TuiChildSession[]): string {
  const count = (state: TuiChildSessionState): number =>
    items.filter((item) => item.state === state).length;
  const questions = count("question");
  const approvals = count("approval");
  return [
    `${SESSIONS_COPY.title} (${items.length})`,
    ...(questions ? [`${questions} question${questions === 1 ? "" : "s"}`] : []),
    ...(approvals ? [`${approvals} approval${approvals === 1 ? "" : "s"}`] : []),
  ].join(" · ");
}

/** How long ago the state of a session changed last: "just now", "5m ago", "3h ago", "2d ago". */
export function sinceLabel(updatedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** The moment the label of a session changes next: "just now" a minute after the change, then at
 * every round number of the step it is told in. A time that is no number never changes. */
export function sinceChangeAt(updatedAt: number, now: number): number | undefined {
  if (!Number.isFinite(updatedAt) || !Number.isFinite(now)) return undefined;
  const elapsed = Math.max(0, now - updatedAt);
  const step = elapsed >= 86_400_000 ? 86_400_000 : elapsed >= 3_600_000 ? 3_600_000 : 60_000;
  return updatedAt + (Math.floor(elapsed / step) + 1) * step;
}

// Local patch (sessions-clock): the earliest change among the sessions - the moment the section
// that shows them is to be drawn again.
export function nextSinceChange(
  sessions: readonly TuiChildSession[],
  now: number,
): number | undefined {
  let next: number | undefined;
  for (const session of sessions) {
    const change = sinceChangeAt(session.updatedAt, now);
    if (change !== undefined && (next === undefined || change < next)) next = change;
  }
  return next;
}

export type ChildSessionsController = {
  items: TuiChildSession[];
  /** The session that created the current one, when one did. */
  creator: TuiChildSession | undefined;
  error: string | undefined;
  selected: TuiChildSession | undefined;
  transcript: SubagentTranscript | undefined;
  loading: boolean;
  transcriptError: string | undefined;
  open(session: TuiChildSession): void;
  back(): void;
};

export function useChildSessions(
  options: TuiOptions,
  sessionId: string | undefined,
): ChildSessionsController {
  // Local patch (panel-memo): the list starts as NO_ITEMS, and starts over as NO_ITEMS - the
  // same array, so that the start draws nothing again.
  const [items, setItems] = React.useState<TuiChildSession[]>(NO_ITEMS);
  const [creator, setCreator] = React.useState<TuiChildSession>();
  const [error, setError] = React.useState<string>();
  const [selected, setSelected] = React.useState<TuiChildSession>();
  const [transcript, setTranscript] = React.useState<SubagentTranscript>();
  const [loading, setLoading] = React.useState(false);
  const [transcriptError, setTranscriptError] = React.useState<string>();
  // A reading that is older than a newer one, or than a change of the session shown, is dropped.
  const listEpoch = React.useRef(0);
  const viewEpoch = React.useRef(0);
  const shown = React.useRef<SubagentTranscript | undefined>(undefined);
  const refreshTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const back = React.useCallback((): void => {
    viewEpoch.current += 1;
    shown.current = undefined;
    setSelected(undefined);
    setTranscript(undefined);
    setLoading(false);
    setTranscriptError(undefined);
  }, []);

  // A list that reads the same as the one shown keeps it: a new array would draw the sidebar
  // and the view again for nothing.
  const shownItems = React.useRef<TuiChildSession[]>([]);
  const shownCreator = React.useRef<TuiChildSession | undefined>(undefined);
  const readList = React.useCallback((): void => {
    if (!options.readChildSessions) return;
    const epoch = ++listEpoch.current;
    const parent = sessionId;
    void options.readChildSessions().then(
      (next) => {
        if (epoch !== listEpoch.current || parent !== options.getMainSessionId?.()) return;
        if (
          !sameSessions(shownItems.current, next.items) ||
          !sameSession(shownCreator.current, next.creator)
        ) {
          shownItems.current = next.items;
          shownCreator.current = next.creator;
          setItems(next.items);
          setCreator(next.creator);
        }
        setError(undefined);
      },
      (cause) => {
        if (epoch === listEpoch.current) setError(String(cause));
      },
    );
  }, [options, sessionId]);

  const refresh = React.useCallback((): void => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(readList, REFRESH_DELAY_MS);
  }, [readList]);

  const readTranscript = React.useCallback(
    async (session: TuiChildSession): Promise<SubagentTranscript> => {
      if (!options.readChildSessionTranscript) throw new Error(SESSIONS_COPY.transcriptUnavailable);
      const snapshot = await options.readChildSessionTranscript(session.sessionId);
      if (snapshot.sessionId !== session.sessionId)
        throw new Error("The transcript is of another session.");
      return hydrateSubagentTranscript(snapshot, options.workspaceDirectory);
    },
    [options],
  );

  const open = React.useCallback(
    (session: TuiChildSession): void => {
      const epoch = ++viewEpoch.current;
      shown.current = undefined;
      setSelected(session);
      setTranscript(undefined);
      setTranscriptError(undefined);
      setLoading(true);
      void readTranscript(session)
        .then(
          (next) => {
            if (epoch !== viewEpoch.current) return;
            shown.current = next;
            setTranscript(next);
          },
          (cause) => {
            if (epoch === viewEpoch.current) setTranscriptError(String(cause));
          },
        )
        .finally(() => {
          if (epoch === viewEpoch.current) setLoading(false);
        });
    },
    [readTranscript],
  );

  // The sessions belong to the session the window shows: it changes, and the list starts over.
  React.useEffect(() => {
    back();
    shownItems.current = [];
    shownCreator.current = undefined;
    setItems(NO_ITEMS);
    setCreator(undefined);
    readList();
    const stop = options.subscribeChildSessions?.(refresh);
    const poll = stop ? undefined : setInterval(readList, LIST_POLL_MS);
    return () => {
      listEpoch.current += 1;
      clearTimeout(refreshTimer.current);
      stop?.();
      if (poll) clearInterval(poll);
    };
  }, [sessionId, readList, refresh, back, options.subscribeChildSessions]);

  // While the turn of the shown session runs its transcript moves on. The state is read off
  // the list, which follows the session; the selection itself is the copy taken when it opened.
  const shownId = selected?.sessionId;
  const shownRunning =
    (items.find((item) => item.sessionId === shownId) ?? selected)?.state === "running";
  React.useEffect(() => {
    if (!shownId || !shownRunning || !selected) return;
    const poll = setInterval(() => {
      const epoch = viewEpoch.current;
      void readTranscript(selected).then(
        (next) => {
          // A transcript that did not move is not drawn again.
          if (epoch !== viewEpoch.current || next.sequenceNumber === shown.current?.sequenceNumber)
            return;
          shown.current = next;
          setTranscript(next);
        },
        () => undefined,
      );
    }, TRANSCRIPT_POLL_MS);
    return () => clearInterval(poll);
  }, [shownId, shownRunning, selected, readTranscript]);

  // Local patch (panel-memo): one object for as long as its members are the same, see the
  // controller of the subagents: the sidebar receives it as a prop.
  return React.useMemo(
    () => ({
      items,
      creator,
      error,
      selected,
      transcript,
      loading,
      transcriptError,
      open,
      back,
    }),
    [items, creator, error, selected, transcript, loading, transcriptError, open, back],
  );
}

/** True when the two lists say the same of the same sessions, in the same order. */
export function sameSessions(
  left: readonly TuiChildSession[],
  right: readonly TuiChildSession[],
): boolean {
  return (
    left.length === right.length && left.every((item, index) => sameSession(item, right[index]))
  );
}

function sameSession(
  left: TuiChildSession | undefined,
  right: TuiChildSession | undefined,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.sessionId === right.sessionId &&
    left.title === right.title &&
    left.state === right.state &&
    left.live === right.live &&
    left.updatedAt === right.updatedAt
  );
}

/** The read-only views of the app: the subagents, and the sessions the current session created. */
export type SidebarViewsController = SubagentsController & {
  sessions: ChildSessionsController;
};

export function useSidebarViews(options: TuiOptions): SidebarViewsController {
  const subagents = useSubagents(options);
  const sessions = useChildSessions(options, options.getMainSessionId?.());
  return React.useMemo(
    () => ({
      ...subagents,
      sessions,
      selected:
        subagents.selected ?? (sessions.selected ? sessionItem(sessions.selected) : undefined),
      // One view at a time: opening one closes the other.
      open: (item: SubagentItem) => {
        if (!isSessionItem(item)) {
          sessions.back();
          subagents.open(item);
          return;
        }
        const session = sessions.items.find(
          (candidate) => candidate.sessionId === item.childSessionId,
        );
        if (!session) return;
        subagents.back();
        sessions.open(session);
      },
      back: () => {
        subagents.back();
        sessions.back();
      },
    }),
    [subagents, sessions],
  );
}
