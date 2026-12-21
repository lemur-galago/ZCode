import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Renderable } from "@mbears/opentui-core";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import { SessionView } from "../src/app-session-view.js";
import {
  SESSION_ITEM_TYPE,
  SESSIONS_COPY,
  nextSinceChange,
  sameSessions,
  sessionItem,
  sessionsTitle,
  sinceChangeAt,
  sinceLabel,
  useSidebarViews,
  type ChildSessionsController,
} from "../src/app-session-children.js";
import { SessionsSection, sessionStateLine } from "../src/app-sidebar-children.js";
import type { TuiChildSession, TuiOptions } from "../src/types.js";

// Local patch (child-sessions-panel): the section of the sessions the current session created,
// its read-only view, and the controller behind them.

type View = Awaited<ReturnType<typeof testRender>>;
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// The rows say how long ago a session changed: the clock is the one of the interface.
const NOW = Date.now();
const session = (overrides: Partial<TuiChildSession> & { sessionId: string }): TuiChildSession => ({
  title: `Title of ${overrides.sessionId}`,
  state: "completed",
  live: true,
  updatedAt: NOW - 5 * 60_000,
  ...overrides,
});

test("the header counts what waits after the total, in the words of the user", () => {
  assert.equal(sessionsTitle([]), "Sessions (0)");
  assert.equal(
    sessionsTitle([
      session({ sessionId: "a", state: "completed" }),
      session({ sessionId: "b", state: "running" }),
    ]),
    "Sessions (2)",
  );
  assert.equal(
    sessionsTitle([
      session({ sessionId: "a", state: "completed" }),
      session({ sessionId: "b", state: "question" }),
      session({ sessionId: "c", state: "approval" }),
    ]),
    "Sessions (3) · 1 question · 1 approval",
  );
  assert.equal(
    sessionsTitle([
      session({ sessionId: "a", state: "question" }),
      session({ sessionId: "b", state: "question" }),
      session({ sessionId: "c", state: "approval" }),
      session({ sessionId: "d", state: "approval" }),
    ]),
    "Sessions (4) · 2 questions · 2 approvals",
  );
  assert.equal(
    sessionsTitle([session({ sessionId: "a", state: "question" })]),
    "Sessions (1) · 1 question",
  );
});

test("the time of the last change is told as how long ago it was", () => {
  assert.equal(sinceLabel(NOW, NOW), "just now");
  assert.equal(sinceLabel(NOW - 59_000, NOW), "just now");
  assert.equal(sinceLabel(NOW - 5 * 60_000, NOW), "5m ago");
  assert.equal(sinceLabel(NOW - 3 * 3_600_000, NOW), "3h ago");
  assert.equal(sinceLabel(NOW - 2 * 86_400_000, NOW), "2d ago");
  // A clock that runs ahead of the store says nothing strange.
  assert.equal(sinceLabel(NOW + 60_000, NOW), "just now");
  assert.equal(
    sessionStateLine(session({ sessionId: "a", state: "question", updatedAt: NOW - 60_000 }), NOW),
    "  waits for an answer · 1m ago",
  );
});

// Local patch (sessions-clock): the moment the words change, and the section that wakes itself.

test("the moment a label changes next is the first round number of its step", () => {
  const at = Date.parse("2026-12-21T10:00:00.000Z");
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  // "just now" a minute after the change, to the millisecond.
  assert.equal(sinceChangeAt(at, at), at + minute);
  assert.equal(sinceChangeAt(at, at + minute - 1), at + minute);
  // Then at every round minute, hour and day.
  assert.equal(sinceChangeAt(at, at + minute), at + 2 * minute);
  assert.equal(sinceChangeAt(at, at + 5 * minute + 1), at + 6 * minute);
  assert.equal(sinceChangeAt(at, at + hour - 1), at + hour);
  assert.equal(sinceChangeAt(at, at + hour), at + 2 * hour);
  assert.equal(sinceChangeAt(at, at + day - 1), at + day);
  // A day is told in whole days: "1d ago" lasts from the first to the second.
  assert.equal(sinceChangeAt(at, at + 26 * hour), at + 48 * hour);
  // A clock that runs ahead of the store: "just now" until a minute after the change.
  assert.equal(sinceChangeAt(at, at - 10 * minute), at + minute);
  // A time that is no number changes nothing.
  assert.equal(sinceChangeAt(Number.NaN, at), undefined);
  assert.equal(sinceChangeAt(at, Number.NaN), undefined);

  // The words are the same from one change to the next, and other right at it.
  const ranges: readonly (readonly [number, number])[] = [
    [0, 3 * minute],
    [hour - minute, hour + minute],
    [day - minute, day + minute],
  ];
  for (const [from, to] of ranges) {
    let change = sinceChangeAt(at, at + from);
    let label = sinceLabel(at, at + from);
    while (change !== undefined && change <= at + to) {
      assert.equal(sinceLabel(at, change - 1), label);
      const next = sinceLabel(at, change);
      assert.notEqual(next, label);
      label = next;
      change = sinceChangeAt(at, change);
    }
  }
});

test("the list is drawn again at the earliest change of its sessions", () => {
  const at = Date.parse("2026-12-21T10:00:00.000Z");
  const items = [
    session({ sessionId: "a", updatedAt: at - 5 * 60_000 }),
    session({ sessionId: "b", updatedAt: at - 59_000 }),
    session({ sessionId: "c", updatedAt: at - 26 * 3_600_000 }),
  ];
  assert.equal(nextSinceChange(items, at), at + 1_000);
  assert.equal(nextSinceChange([items[0]!, items[2]!], at), at + 60_000);
  assert.equal(nextSinceChange([], at), undefined);
  // A session whose time is no number asks for nothing.
  assert.equal(
    nextSinceChange([session({ sessionId: "a", updatedAt: Number.NaN })], at),
    undefined,
  );
});

test("a session stands in the one read-only selection as an item of the subagents", () => {
  const item = sessionItem(session({ sessionId: "sess_a", state: "approval" }));
  assert.equal(item.childSessionId, "sess_a");
  assert.equal(item.title, "Title of sess_a");
  assert.equal(item.subagentType, SESSION_ITEM_TYPE);
  assert.equal(item.status, "waiting");
  // The states an item has no word for are the nearest ones.
  assert.equal(sessionItem(session({ sessionId: "a", state: "interrupted" })).status, "cancelled");
  assert.equal(sessionItem(session({ sessionId: "a", state: "offline" })).status, "lost");
  assert.equal(SESSIONS_COPY.state.offline, "not in this process");
});

test("two lists that say the same keep the one shown", () => {
  const shown = [session({ sessionId: "a" }), session({ sessionId: "b", state: "running" })];
  // The same words in other objects: nothing changed.
  assert.equal(sameSessions(shown, structuredClone(shown)), true);
  assert.equal(
    sameSessions(shown, [shown[0], session({ sessionId: "b", state: "failed" })]),
    false,
  );
  assert.equal(sameSessions(shown, [shown[0]!, shown[1]!, session({ sessionId: "c" })]), false);
  assert.equal(sameSessions([], []), true);
});

function shown(lines: string[], text: string): boolean {
  return lines.some((line) => line.includes(text));
}

function controller(overrides: Partial<ChildSessionsController> = {}): ChildSessionsController {
  return {
    items: [],
    creator: undefined,
    error: undefined,
    selected: undefined,
    transcript: undefined,
    loading: false,
    transcriptError: undefined,
    open() {},
    back() {},
    ...overrides,
  };
}

async function show(element: React.ReactElement, width = 60, height = 30) {
  const previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  let view: View | undefined;
  await act(async () => {
    view = await testRender(element, { height, width });
    await view.flush();
  });
  const paint = async (): Promise<void> => {
    for (let pass = 0; pass < 2; pass += 1) {
      await act(async () => {
        await settle();
        await view?.renderOnce();
      });
    }
  };
  await paint();
  const frame = () => (view?.captureCharFrame().split("\n") ?? []).map((line) => line.trimEnd());
  const rowOf = (text: string): number => frame().findIndex((line) => line.includes(text));
  // What the tree holds: every renderable under the root, counted.
  const drawn = (): number => {
    const count = (node: Renderable): number =>
      1 + node.getChildren().reduce((sum, child) => sum + count(child), 0);
    return view ? count(view.renderer.root) : 0;
  };
  return {
    frame,
    rowOf,
    drawn,
    paint,
    // Markdown is parsed in a worker: the text of an answer lands a few frames later.
    waitFor: async (text: string): Promise<void> => {
      for (let attempt = 0; attempt < 200 && !shown(frame(), text); attempt++) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          await view?.renderOnce();
        });
      }
      assert.ok(shown(frame(), text), `No row with "${text}":\n${frame().join("\n")}`);
    },
    click: async (text: string): Promise<void> => {
      const row = rowOf(text);
      assert.notEqual(row, -1, `No row with "${text}".`);
      const column = frame()[row]?.indexOf(text) ?? -1;
      assert.ok(column >= 0);
      await act(async () => {
        await view?.mockMouse.click(column + 1, row);
        await settle();
      });
      await paint();
    },
    close: async (): Promise<void> => {
      await act(async () => {
        view?.renderer.destroy();
      });
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous;
    },
  };
}

test("the section lists the sessions under a header that counts what waits, and opens on a click", async () => {
  const items = [
    session({ sessionId: "sess_first", title: "Worker", state: "question" }),
    session({
      sessionId: "sess_second",
      title: "Background audit",
      state: "completed",
      live: false,
    }),
  ];
  const creator = session({ sessionId: "sess_main", title: "Main session", state: "running" });
  const opened: string[] = [];
  const switched: string[] = [];
  const screen = await show(
    React.createElement("box", { style: { height: 30, width: 60 } }, [
      React.createElement(SessionsSection, {
        controller: controller({ items, creator }),
        expanded: true,
        onToggle() {},
        onOpen: (item) => {
          opened.push(item.sessionId);
        },
        onOpenCreator: (item) => {
          switched.push(item.sessionId);
        },
      }),
    ]),
  );
  try {
    const lines = screen.frame();
    assert.ok(lines.some((line) => line.includes("▼ Sessions (2) · 1 question")));
    // The session that created the current one is the way back, above the rows.
    assert.ok(lines.some((line) => line.includes("↑ Main session")));
    assert.ok(lines.some((line) => line.includes("· Worker")));
    assert.ok(shown(lines, "waits for an answer · 5m ago"), lines.join("\n"));
    // A session that is not in this process says so by its title, and by its state.
    assert.ok(lines.some((line) => line.includes("· Background audit (stored)")));
    assert.ok(lines.some((line) => line.includes("turn ended · 5m ago")));

    await screen.click("Worker");
    await screen.click("Background audit");
    await screen.click("↑ Main session");
    assert.deepEqual(opened, ["sess_first", "sess_second"]);
    assert.deepEqual(switched, ["sess_main"]);
  } finally {
    await screen.close();
  }
});

test("a folded section is its header alone, and an empty one says so", async () => {
  const items = [session({ sessionId: "sess_first", title: "Worker", state: "approval" })];
  const folded = await show(
    React.createElement("box", { style: { height: 10, width: 60 } }, [
      React.createElement(SessionsSection, {
        controller: controller({ items }),
        expanded: false,
        onToggle() {},
        onOpen() {},
        onOpenCreator() {},
      }),
    ]),
  );
  try {
    assert.ok(folded.frame().some((line) => line.includes("▶ Sessions (1) · 1 approval")));
    assert.equal(
      folded.frame().some((line) => line.includes("Worker")),
      false,
    );
  } finally {
    await folded.close();
  }
  const empty = await show(
    React.createElement("box", { style: { height: 10, width: 60 } }, [
      React.createElement(SessionsSection, {
        controller: controller(),
        expanded: true,
        onToggle() {},
        onOpen() {},
        onOpenCreator() {},
      }),
    ]),
  );
  try {
    assert.ok(empty.frame().some((line) => line.includes(SESSIONS_COPY.empty)));
    assert.equal(SESSIONS_COPY.listUnavailable, "Session list unavailable.");
  } finally {
    await empty.close();
  }
});

// The timers of the section stand in the place of the ones of the runtime: the test holds them,
// counts them and fires them when the clock reaches them. The clock stands still until the test
// moves it. The timers of everyone else - the renderer, the mock mouse - run as they are.
type HeldTimer = { at: number; detached: boolean; fire(): void };

function clockOf(t: TestContext, start: number) {
  type Timers = {
    setTimeout: (fire: () => void, delay?: number) => object;
    clearTimeout: (handle: object) => void;
  };
  let time = start;
  const timers = new Map<object, HeldTimer>();
  // The timers of the runtime stay in their place for everyone else: the renderer sets one per
  // frame it draws, and a click of the mock mouse waits on one.
  const runtime = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  t.mock.method(Date, "now", () => time);
  t.mock.method(globalThis as unknown as Timers, "setTimeout", (fire: () => void, delay = 0) => {
    // The timer of the section is told by the file that sets it.
    if (!(new Error().stack ?? "").includes("app-sidebar-children"))
      return runtime.setTimeout(fire, delay);
    const timer: HeldTimer = { at: time + delay, detached: false, fire };
    const handle = {
      unref: () => {
        timer.detached = true;
      },
    };
    timers.set(handle, timer);
    return handle;
  });
  t.mock.method(globalThis as unknown as Timers, "clearTimeout", (handle: object) => {
    if (timers.delete(handle)) return;
    runtime.clearTimeout(handle as NodeJS.Timeout);
  });
  return {
    timers,
    time: () => time,
    /** The clock moves, and every timer it reaches fires, as the runtime would make them. */
    advance: async (ms: number): Promise<void> => {
      time += ms;
      for (const [handle, timer] of timers) {
        if (timer.at > time) continue;
        timers.delete(handle);
        await act(async () => {
          timer.fire();
          await settle();
        });
      }
    },
  };
}

// A host that draws the section again when a row is opened, as the sidebar draws it again when
// something else changed, and that folds the section from its header.
function Host(props: { controller: ChildSessionsController }): React.ReactElement {
  const [expanded, setExpanded] = React.useState(true);
  const [, again] = React.useState(0);
  return React.createElement(SessionsSection, {
    controller: props.controller,
    expanded,
    onToggle: () => setExpanded((value) => !value),
    onOpen: () => again((value) => value + 1),
    onOpenCreator() {},
  });
}

test("the rows tell the time on by themselves, from one timer that goes with the section", async (t) => {
  const at = Date.parse("2026-12-21T10:00:00.000Z");
  const clock = clockOf(t, at);
  const items = [
    session({ sessionId: "sess_fresh", title: "Fresh", state: "running", updatedAt: at - 59_000 }),
    session({ sessionId: "sess_recent", title: "Recent", updatedAt: at - 5 * 60_000 }),
    session({ sessionId: "sess_old", title: "Old", updatedAt: at - 26 * 3_600_000 }),
  ];
  const screen = await show(React.createElement(Host, { controller: controller({ items }) }));
  // The second line of the row of a session: its state and the time of its last change.
  const stateOf = (title: string): string => {
    const lines = screen.frame();
    const row = lines.findIndex((line) => line.includes(`· ${title}`));
    return (lines[row + 1] ?? "").trim();
  };
  // The one timer of the section: when it fires and whether it holds the process.
  const timer = (): HeldTimer | undefined => [...clock.timers.values()][0];
  try {
    assert.equal(stateOf("Fresh"), "running · just now");
    assert.equal(stateOf("Recent"), "turn ended · 5m ago");
    assert.equal(stateOf("Old"), "turn ended · 1d ago");
    const drawn = screen.drawn();

    // A millisecond before the change nothing happens; at it the words move on by themselves.
    await clock.advance(999);
    assert.equal(stateOf("Fresh"), "running · just now");
    await clock.advance(1);
    await screen.paint();
    assert.equal(stateOf("Fresh"), "running · 1m ago");
    assert.equal(stateOf("Recent"), "turn ended · 5m ago");

    // One timer did it, for the change that came first; the next is set for the next change, and
    // does not keep the process alive.
    assert.equal(clock.timers.size, 1);
    assert.equal(timer()?.at, at + 60_000);
    assert.equal(timer()?.detached, true);

    // The next change is the next session's turn.
    await clock.advance(58_999);
    assert.equal(stateOf("Recent"), "turn ended · 5m ago");
    await clock.advance(1);
    await screen.paint();
    assert.equal(stateOf("Recent"), "turn ended · 6m ago");
    assert.equal(stateOf("Fresh"), "running · 1m ago");
    assert.equal(timer()?.at, at + 61_000);

    // Drawn again from outside - a row was opened -, the timer is set anew and is still the one.
    const before = timer();
    for (let click = 0; click < 20; click += 1) await screen.click("Fresh");
    assert.equal(clock.timers.size, 1);
    assert.notEqual(timer(), before);
    assert.equal(timer()?.at, at + 61_000);

    // Many changes later there is still the one timer, and the tree holds what it held.
    for (let change = 0; change < 40; change += 1) {
      const wait = (timer()?.at ?? clock.time()) - clock.time();
      await clock.advance(wait);
      await screen.paint();
      assert.equal(clock.timers.size, 1, `timers after change ${change}`);
    }
    // Forty changes: twenty minutes of "Fresh" and twenty of "Recent".
    assert.equal(stateOf("Fresh"), "running · 21m ago");
    assert.equal(stateOf("Recent"), "turn ended · 26m ago");
    assert.equal(clock.time(), at + 1_260_000);
    assert.equal(screen.drawn(), drawn);

    // A folded section has no rows to tell the time of, and no timer; unfolded, one again.
    await screen.click("Sessions (3)");
    assert.equal(screen.rowOf("· Fresh"), -1);
    assert.equal(clock.timers.size, 0);
    await clock.advance(60 * 60_000);
    assert.equal(clock.timers.size, 0);
    await screen.click("Sessions (3)");
    assert.equal(clock.timers.size, 1);
    assert.equal(stateOf("Fresh"), "running · 1h ago");
  } finally {
    await screen.close();
  }
  // The timer went with the section: nothing is left to fire.
  assert.equal(clock.timers.size, 0);
  await clock.advance(24 * 60 * 60_000);
  assert.equal(clock.timers.size, 0);
});

test("the view shows the transcript read-only, with the way to the session and the way back", async () => {
  const selected = session({ sessionId: "sess_child", title: "Worker", state: "completed" });
  let switched = 0;
  let wentBack = 0;
  const screen = await show(
    React.createElement("box", { style: { height: 30, width: 60 } }, [
      React.createElement(SessionView, {
        controller: controller({
          items: [selected],
          selected,
          back() {
            wentBack += 1;
          },
          transcript: {
            sessionId: "sess_child",
            sequenceNumber: 4,
            messages: [
              { role: "user", content: "Check the stand" },
              { role: "agent", content: "The stand is up." },
            ],
            liveModelText: "",
            toolNamesById: new Map(),
            assistantMessageIdsByToolCallId: new Map(),
          },
        }),
        copy: getZCodeCopy("en-US").tui,
        contentWidth: 58,
        pendingMain: true,
        onSwitch: () => {
          switched += 1;
        },
      }),
    ]),
  );
  try {
    const lines = screen.frame();
    assert.ok(lines.some((line) => line.includes("Worker · turn ended")));
    assert.ok(lines.some((line) => line.includes(SESSIONS_COPY.readonly)));
    assert.ok(lines.some((line) => line.includes(SESSIONS_COPY.pendingMain)));
    await screen.waitFor("The stand is up.");
    await screen.click(SESSIONS_COPY.switchTo);
    assert.equal(switched, 1);
    await screen.click(SESSIONS_COPY.back);
    assert.equal(wentBack, 1);
  } finally {
    await screen.close();
  }
});

test("the controller reads the sessions, follows their changes, and opens one like a subagent", async () => {
  let notify: (() => void) | undefined;
  let stopped = 0;
  const reads: string[] = [];
  const transcripts: string[] = [];
  const items = [
    session({ sessionId: "sess_child", title: "Worker", state: "question" }),
    session({ sessionId: "sess_other", title: "Audit", state: "completed" }),
  ];
  const options = {
    getMainSessionId: () => "sess_main",
    readChildSessions: async () => {
      reads.push("list");
      return { items, creator: session({ sessionId: "sess_creator", title: "Creator" }) };
    },
    readChildSessionTranscript: async (sessionId: string) => {
      transcripts.push(sessionId);
      return {
        sessionId,
        sequenceNumber: 0,
        messages: [{ role: "agent", content: "Which stand: yourpharm or medway?" }],
        events: [],
        replayMessageIds: [],
      };
    },
    subscribeChildSessions: (listener: () => void) => {
      notify = listener;
      return () => {
        stopped += 1;
      };
    },
    workspaceDirectory: "/work",
  } as unknown as TuiOptions;

  let latest: ReturnType<typeof useSidebarViews> | undefined;
  const switched: string[] = [];
  function Probe(props: { options: TuiOptions }): React.ReactElement {
    const views = useSidebarViews(props.options);
    latest = views;
    return React.createElement(
      "box",
      { style: { flexDirection: "column", height: 30, width: 60 } },
      [
        React.createElement(
          "text",
          { id: "probe" },
          [
            views.sessions.items.length,
            views.sessions.creator?.title ?? "-",
            views.sessions.selected?.sessionId ?? "-",
            views.selected?.subagentType ?? "-",
          ].join("|"),
        ),
        React.createElement(SessionsSection, {
          controller: views.sessions,
          expanded: true,
          onToggle() {},
          onOpen: (item) => views.open(sessionItem(item)),
          onOpenCreator: (item) => {
            switched.push(item.sessionId);
          },
        }),
        views.sessions.selected
          ? React.createElement(SessionView, {
              controller: views.sessions,
              copy: getZCodeCopy("en-US").tui,
              contentWidth: 58,
              pendingMain: false,
              onSwitch: () => {
                switched.push(views.sessions.selected!.sessionId);
              },
            })
          : null,
      ],
    );
  }
  const screen = await show(React.createElement(Probe, { options }));
  try {
    // The probe line carries the state of the controller.
    assert.ok(screen.frame().some((line) => line.includes("2|Creator|-|-")));
    assert.equal(reads.length, 1);

    // A row opens the session; the transcript is read for it, once.
    await screen.click("Worker");
    await act(async () => {
      await settle();
      await settle();
    });
    assert.deepEqual(transcripts, ["sess_child"]);
    await screen.waitFor("Which stand: yourpharm or medway?");
    assert.ok(screen.frame().some((line) => line.includes("2|Creator|sess_child|session")));
    // One view at a time: the selection of the app names the session.
    assert.equal(latest!.selected?.childSessionId, "sess_child");
    assert.equal(latest!.sessions.selected?.title, "Worker");

    // Back closes the view; a change told re-reads the list - a moment later, so that a burst
    // of changes costs one reading.
    await screen.click(SESSIONS_COPY.back);
    assert.ok(screen.frame().some((line) => line.includes("2|Creator|-|-")));
    await act(async () => {
      notify!();
    });
    for (let attempt = 0; attempt < 100 && reads.length < 2; attempt++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await settle();
      });
    }
    assert.equal(reads.length, 2);

    // The way back to the creator switches to it.
    await screen.click("↑ Creator");
    assert.deepEqual(switched, ["sess_creator"]);
  } finally {
    await screen.close();
  }
  // The subscription of the interface does not outlive it.
  assert.equal(stopped, 1);
});
