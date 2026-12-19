// Local patch (child-sessions-panel): /resume of a session that is live in this process.
//
// Before the patch /resume of a session the window's session had created closed the family
// of the window - and every running root of it - and loaded the session from the store. A
// live root is shown as it is now: the window takes its app, and the app it left is kept
// while its family works. The failures here are quiet - a running session stops, and the
// window looks as if nothing happened - so the ways of switching have tests.

import assert from "node:assert/strict";
import test from "node:test";
import type { TuiSubagentTranscriptSnapshot } from "@zcode/tui";
import { createCommandCenter, type CommandCenterApp } from "../src/command-center.js";
import type { TuiPromptHandler } from "../src/tui-command-state.js";
import {
  attachTuiChildSessions,
  createAppSubscriptions,
  createLiveSessionSwitch,
  sameLiveFamily,
  type LiveCapableApp,
  type LiveSwitchHost,
} from "../src/tui-live-switch.js";

type Fake = LiveCapableApp & { work: boolean; log: string[] };

/** A family of the standalone CLI: a main app and the roots its manager owns. */
function family(name: string, ...ids: string[]) {
  const members: Fake[] = [];
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of listeners) listener();
  };
  for (const id of ids) {
    const sessionId = `sess_${name}_${id}`;
    members.push({
      sessionId,
      traceId: `trace_${sessionId}`,
      work: false,
      log: [],
      getLocale: () => "en-US",
      getModel: () => "model",
      getTheme: () => "dark",
      getThoughtLevel: () => undefined,
      loadSessionTranscript: async () => [
        { role: "user" as const, content: `transcript of ${sessionId}` },
      ],
      getSessionTitle: async () => `title of ${sessionId}`,
      readChildSessions: async () => ({ items: [] }),
      readChildSessionTranscript: async (): Promise<TuiSubagentTranscriptSnapshot> => ({
        sessionId: `sess_${name}_child`,
        sequenceNumber: 0,
        messages: [],
        events: [],
        replayMessageIds: [],
      }),
      subscribeChildSessions: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      findLiveSession: (wanted: string) => members.find((member) => member.sessionId === wanted),
      hasLiveWork: () => members.some((member) => member.work),
      focusSession: () => {
        members[0]!.log.push(`focus ${sessionId}`);
      },
    } as unknown as Fake);
  }
  return {
    main: members[0]!,
    child: members[1]!,
    members,
    tell,
  };
}

/** A session that is not live here: the command center loads it and resumes it. */
function storedApp(sessionId: string): CommandCenterApp {
  return {
    sessionId,
    traceId: `trace_${sessionId}`,
    resume: async () => ({
      appliedMessageCount: 0,
      directory: "D:\\work",
      interruptedToolCount: 0,
      messageCount: 0,
      partCount: 0,
    }),
  } as unknown as CommandCenterApp;
}

/** What the window did: the apps it showed, and those it asked the host to release. */
function window(initial?: LiveCapableApp) {
  const shown: string[] = [];
  const released: string[] = [];
  let parked: LiveCapableApp[] = [];
  const host: LiveSwitchHost & { setParked(apps: LiveCapableApp[]): void } = {
    current: () => initial,
    parked: () => parked,
    show: (app) => {
      shown.push(app.sessionId);
      initial = app;
      parked = parked.filter((candidate) => candidate !== app);
    },
    release: async (app) => {
      // As the prompt handler does: an app with work stays in the background.
      released.push(app.sessionId);
      parked = [...parked, app];
    },
    setParked(apps) {
      parked = apps;
    },
  };
  return { host, shown, released, switcher: createLiveSessionSwitch(host) };
}

const SUBMIT = { abortSignal: new AbortController().signal };

test("a session that is not live in this process is left to the usual resume", async () => {
  const a = family("a", "main");
  const w = window(a.main);
  assert.equal(await w.switcher.switchTo("sess_elsewhere"), undefined);
  assert.deepEqual(w.shown, []);
  assert.deepEqual(w.released, []);
});

test("the window takes a live child of its own family: nothing is closed or loaded", async () => {
  const a = family("a", "main", "child");
  const w = window(a.main);
  const result = await w.switcher.switchTo(a.child.sessionId);
  assert.equal(result?.app, a.child);
  // The transcript to show is read off the live app; the store is not loaded into it.
  assert.deepEqual(result?.restoredMessages, [
    { role: "user", content: "transcript of sess_a_child" },
  ]);
  assert.deepEqual(w.shown, ["sess_a_child"]);
  assert.deepEqual(w.released, []);
  // The child is the session the window shows: roots created from now on start in its mode.
  assert.deepEqual(a.main.log, ["focus sess_a_child"]);
});

test("back to the creator, and to the session the window shows already", async () => {
  const a = family("a", "main", "child");
  const w = window(a.main);
  await w.switcher.switchTo(a.child.sessionId);
  const back = await w.switcher.switchTo(a.main.sessionId);
  assert.equal(back?.app, a.main);
  assert.deepEqual(w.shown, ["sess_a_child", "sess_a_main"]);
  assert.deepEqual(w.released, []);
  // Already shown: the window is not asked to take it again.
  const again = await w.switcher.switchTo(a.main.sessionId);
  assert.equal(again?.restoredMessages[0]?.content, "transcript of sess_a_main");
  assert.deepEqual(w.shown, ["sess_a_child", "sess_a_main"]);
  assert.deepEqual(a.main.log, ["focus sess_a_child", "focus sess_a_main"]);
});

test("a root of a family kept in the background is found, and the family the window left is released", async () => {
  const a = family("a", "main", "child");
  const b = family("b", "other");
  const w = window(b.main);
  w.host.setParked([a.main]);
  const result = await w.switcher.switchTo(a.child.sessionId);
  assert.equal(result?.app, a.child);
  assert.deepEqual(w.shown, ["sess_a_child"]);
  // Another family: whether it stays is for the host to say.
  assert.deepEqual(w.released, ["sess_b_other"]);
  // In the background: the main app of the first family, and the one the window just left.
  assert.deepEqual(
    w.host.parked().map((app) => app.sessionId),
    ["sess_a_main", "sess_b_other"],
  );
  // Coming back to the other family: the first one is asked about in its turn.
  await w.switcher.switchTo(b.main.sessionId);
  assert.deepEqual(w.shown, ["sess_a_child", "sess_b_other"]);
  assert.deepEqual(w.released, ["sess_b_other", "sess_a_child"]);
});

test("one family is told by the manager both apps answer to", () => {
  const a = family("a", "main", "child");
  const b = family("b", "other");
  assert.equal(sameLiveFamily(a.main, a.child), true);
  assert.equal(sameLiveFamily(a.child, a.main), true);
  assert.equal(sameLiveFamily(a.main, a.main), true);
  assert.equal(sameLiveFamily(a.main, b.main), false);
  assert.equal(sameLiveFamily(undefined, a.main), false);
});

test("a subscription follows the app the window shows", () => {
  const log: string[] = [];
  let notify: (() => void) | undefined;
  const subscriptions = createAppSubscriptions<{ id: string }>((app, listener) => {
    log.push(`attach ${app.id}`);
    notify = listener;
    return () => {
      log.push(`detach ${app.id}`);
    };
  });
  const heard: string[] = [];
  const stop = subscriptions.subscribe(() => heard.push("heard"));
  // No app yet: nothing to attach to.
  assert.deepEqual(log, []);
  const first = { id: "first" };
  subscriptions.follow(first);
  assert.deepEqual(log, ["attach first"]);
  notify!();
  assert.deepEqual(heard, ["heard"]);
  // The same app is not attached twice.
  subscriptions.follow(first);
  assert.deepEqual(log, ["attach first"]);
  subscriptions.follow({ id: "second" });
  assert.deepEqual(log, ["attach first", "detach first", "attach second"]);
  stop();
  subscriptions.follow(undefined);
  // Without a listener nothing is attached to the next app.
  subscriptions.follow({ id: "third" });
  assert.deepEqual(log, ["attach first", "detach first", "attach second", "detach second"]);
});

test("the queries of the panel read off the app the window shows, and follow it", async () => {
  const a = family("a", "main", "child");
  const b = family("b", "other");
  let current: Fake = a.main;
  let created = 0;
  const getApp = async (): Promise<CommandCenterApp> => {
    created += 1;
    return current;
  };
  const subscriptions = createAppSubscriptions<LiveCapableApp>(
    (app, notify) => app.subscribeChildSessions?.(notify) ?? (() => undefined),
  );
  const handler = {} as TuiPromptHandler;
  attachTuiChildSessions(handler, getApp, subscriptions);
  const listed = await handler.readChildSessions!();
  assert.deepEqual(listed, { items: [] });
  assert.equal(
    (await handler.readChildSessionTranscript!("sess_a_child")).sessionId,
    "sess_a_child",
  );

  // A change in the family is told to the interface, after the app was created.
  const heard: string[] = [];
  const stop = handler.subscribeChildSessions!(() => heard.push("change"));
  await new Promise((resolve) => setImmediate(resolve));
  a.tell();
  assert.deepEqual(heard, ["change"]);

  // The window shows another family: its changes are told, and the old family's are not.
  current = b.main;
  subscriptions.follow(current);
  a.tell();
  assert.deepEqual(heard, ["change"]);
  b.tell();
  assert.deepEqual(heard, ["change", "change"]);

  // An interface that went away is not told any more.
  stop();
  b.tell();
  assert.deepEqual(heard, ["change", "change"]);

  // An app that cannot read the transcript says so instead of showing nothing.
  current = { sessionId: "sess_bare", traceId: "trace_bare" } as unknown as Fake;
  await assert.rejects(() => handler.readChildSessionTranscript!("sess_a_child"), /unavailable/u);
});

test("/resume of a live session shows it as it is, and does not load it", async () => {
  const a = family("a", "main", "child");
  const loaded: Array<string | undefined> = [];
  const switched: Array<string | undefined> = [];
  const commandCenter = createCommandCenter({
    getApp: async () => {
      throw new Error("getApp is not asked for /resume");
    },
    getMode: () => "build",
    switchToLiveSession: async (sessionId) => {
      switched.push(sessionId);
      return sessionId === a.child.sessionId
        ? {
            app: a.child as unknown as CommandCenterApp,
            restoredMessages: [{ role: "user", content: "kept" }],
          }
        : undefined;
    },
    resumeApp: async (sessionId) => {
      loaded.push(sessionId);
      return storedApp(sessionId ?? "sess_last");
    },
  });

  const live = await commandCenter(`/resume ${a.child.sessionId}`, SUBMIT);
  assert.deepEqual(switched, [a.child.sessionId]);
  assert.deepEqual(loaded, []);
  assert.equal(live.resetSessionProjection, true);
  assert.deepEqual(live.restoredMessages, [{ role: "user", content: "kept" }]);
  assert.equal(live.sessionTitle, "title of sess_a_child");
  assert.match(live.response, /sess_a_child is running in this process/u);

  // A session that is not live here is loaded as before.
  const stored = await commandCenter("/resume sess_stored", SUBMIT);
  assert.deepEqual(switched, [a.child.sessionId, "sess_stored"]);
  assert.deepEqual(loaded, ["sess_stored"]);
  assert.equal(stored.resetSessionProjection, undefined);
});

test("/resume without a session does not ask for a live one", async () => {
  const asked: Array<string | undefined> = [];
  const commandCenter = createCommandCenter({
    getApp: async () => {
      throw new Error("getApp is not asked for /resume");
    },
    resumeApp: async (sessionId) => {
      asked.push(sessionId);
      return storedApp("sess_last");
    },
    switchToLiveSession: async () => {
      throw new Error("a live session is looked for by its id alone");
    },
  });
  await commandCenter("/resume", SUBMIT);
  assert.deepEqual(asked, [undefined]);
});
