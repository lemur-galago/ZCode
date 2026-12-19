import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@mbears/opentui-react/test-utils";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import { SessionView } from "../src/app-session-view.js";
import {
  SESSION_ITEM_TYPE,
  SESSIONS_COPY,
  sameSessions,
  sessionItem,
  sessionsTitle,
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
  return {
    frame,
    rowOf,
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
