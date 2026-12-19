// Local patch (child-sessions-panel): the window shows a session that is live in this process.
//
// The sessions a session creates with CreateSession, and the forks it makes, run as roots of
// the same process. Before the patch /resume of one of them built a second app for it - the
// store knows nothing of the live one - and closed the family the window left, which ended
// every running root of it. Now a live root is shown as it is: the window takes its app,
// nothing is loaded and nothing is stopped, and the turn that runs in it keeps sending its
// events.
//
// The app the window leaves is closed as before, unless its family has work - a turn that
// runs or is queued, a waiting question or approval - or a live child. Such an app stays in
// the process until the exit, so that the window comes back to it, and to its children, the
// same way.

import type { TuiChildSessionsSnapshot, TuiSubagentTranscriptSnapshot } from "@zcode/tui";
import type { CommandCenterApp, CommandCenterLiveSwitch } from "./command-center/types.js";
import type { TuiPromptHandler } from "./tui-command-state.js";

type Listener = () => void;

/** An app of a family of the standalone CLI: it finds the live roots and says whether they work. */
export type LiveCapableApp = CommandCenterApp & {
  readChildSessions?(): Promise<TuiChildSessionsSnapshot>;
  readChildSessionTranscript?(sessionId: string): Promise<TuiSubagentTranscriptSnapshot>;
  subscribeChildSessions?(listener: Listener): () => void;
  findLiveSession?(sessionId: string): LiveCapableApp | undefined;
  hasLiveWork?(): boolean;
  focusSession?(): void;
};

export type LiveSwitchHost = {
  /** The app the window shows now. */
  current(): LiveCapableApp | undefined;
  /** The apps that stay in the process while the window shows another one. */
  parked(): readonly LiveCapableApp[];
  /** The window takes the app: its events and its mode. */
  show(app: LiveCapableApp): void;
  /** The window has left the app: keep it while its family works, close it otherwise. */
  release(app: LiveCapableApp): Promise<void>;
};

/** One family: the second app is a root of the manager of the first, or the other way round. */
export function sameLiveFamily(
  left: LiveCapableApp | undefined,
  right: LiveCapableApp | undefined,
): boolean {
  if (!left || !right) return false;
  return (
    left === right ||
    left.findLiveSession?.(right.sessionId) === right ||
    right.findLiveSession?.(left.sessionId) === left
  );
}

export function createLiveSessionSwitch(host: LiveSwitchHost) {
  /** The live app of the session: in the family of the window, or in one kept in the background. */
  function find(sessionId: string): LiveCapableApp | undefined {
    const seen = new Set<LiveCapableApp>();
    for (const family of [host.current(), ...host.parked()]) {
      if (!family || seen.has(family)) continue;
      seen.add(family);
      const live = family.findLiveSession?.(sessionId);
      if (live) return live;
    }
    return undefined;
  }
  return {
    find,
    /** /resume of a session that is live here; undefined when the session is not. */
    async switchTo(sessionId: string): Promise<CommandCenterLiveSwitch | undefined> {
      const live = find(sessionId);
      if (!live) return undefined;
      const previous = host.current();
      if (previous !== live) {
        const stays = sameLiveFamily(previous, live);
        host.show(live);
        live.focusSession?.();
        if (previous && !stays) await host.release(previous);
      }
      return { app: live, restoredMessages: (await live.loadSessionTranscript?.()) ?? [] };
    },
  };
}

/**
 * Subscriptions that must follow the app the window shows. The interface subscribes once; the
 * app it is attached to changes with /new, /resume and a switch to a live session.
 */
export function createAppSubscriptions<App>(attach: (app: App, notify: () => void) => () => void) {
  const listeners = new Set<() => void>();
  let current: App | undefined;
  let attached = false;
  let stop: (() => void) | undefined;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const bind = (): void => {
    if (current && listeners.size > 0 && !attached) {
      attached = true;
      stop = attach(current, notify);
    }
  };
  return {
    /** Called when the app the window shows may have changed, and once after it was created. */
    follow(app: App | undefined): void {
      if (app === current) return;
      stop?.();
      stop = undefined;
      attached = false;
      current = app;
      bind();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      bind();
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The queries of the panel of child sessions on the prompt handler: read off the current app. */
export function attachTuiChildSessions(
  submitPrompt: TuiPromptHandler,
  getApp: () => Promise<CommandCenterApp>,
  subscriptions: ReturnType<typeof createAppSubscriptions<LiveCapableApp>>,
): void {
  const liveApp = async (): Promise<LiveCapableApp> =>
    (await getApp()) as unknown as LiveCapableApp;
  const NO_SESSIONS: TuiChildSessionsSnapshot = { items: [] };
  submitPrompt.readChildSessions = async () =>
    (await (await liveApp()).readChildSessions?.()) ?? NO_SESSIONS;
  submitPrompt.readChildSessionTranscript = async (sessionId) => {
    const app = await liveApp();
    if (!app.readChildSessionTranscript)
      throw new Error("The transcript of the session is unavailable.");
    return app.readChildSessionTranscript(sessionId);
  };
  submitPrompt.subscribeChildSessions = (listener) => {
    const stop = subscriptions.subscribe(listener);
    // The app may not exist yet when the interface subscribes: follow it once it does.
    void liveApp().then(
      (app) => subscriptions.follow(app),
      () => undefined,
    );
    return stop;
  };
}
