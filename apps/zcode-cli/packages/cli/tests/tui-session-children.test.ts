import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import {
  createSessionEvent,
  createSessionId,
  SessionEventType,
  type SessionEvent,
} from "@zcode/contracts";
// The runner of the interface is not exported from its package. Its module is a TSX one, which
// the options of this package do not compile - as in tui-subagents.test.ts; tsx runs it all the
// same.
// @ts-expect-error The module resolves to a TSX file.
import { runTuiWithRenderer } from "../../tui/src/tui.js";
import type {
  TuiChildSession,
  TuiChildSessionsSnapshot,
  TuiOptions,
  TuiSubagentTranscriptSnapshot,
} from "../../tui/src/types.js";

// Local patch (child-sessions-panel): the section of the sessions the current session created,
// in the whole interface: what a click does, what Enter and Escape do in its view, and that the
// view of a subagent kept its own ways.

const main = createSessionId("main");
const creator = createSessionId("creator");
const child = createSessionId("child");
const child2 = createSessionId("child2");
const CHILD_PROMPT = "work in the background";
const CHILD_ANSWER = "background work is done";

const event = (
  type: SessionEvent["type"],
  sessionId: string,
  payload: Record<string, unknown> = {},
  sequenceNumber = 1,
) => createSessionEvent(type, sessionId as never, payload, { sequenceNumber });
const stream = (delta: string, sessionId: string, sequenceNumber: number) =>
  event(
    SessionEventType.ModelStreaming,
    sessionId,
    { kind: "text_delta", assistantMessageId: "answer", delta },
    sequenceNumber,
  );
const transcript = (sessionId: string): TuiSubagentTranscriptSnapshot => ({
  sessionId,
  sequenceNumber: 2,
  messages: [{ role: "user", content: CHILD_PROMPT }],
  replayMessageIds: ["answer"],
  events: [
    event(SessionEventType.ModelStreaming, sessionId, {
      kind: "start",
      assistantMessageId: "answer",
    }),
    stream(CHILD_ANSWER, sessionId, 2),
  ],
});
const row = (
  sessionId: string,
  title: string,
  state: TuiChildSession["state"],
): TuiChildSession => ({
  sessionId,
  title,
  state,
  live: true,
  updatedAt: Date.now(),
});

async function fixture(list: () => TuiChildSessionsSnapshot) {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    width: 145,
    height: 40,
    screenMode: "alternate-screen",
    useThread: false,
  });
  terminal.renderer.waitForThemeMode = async () => "dark";
  let sink: ((event: SessionEvent) => void) | undefined;
  let told: (() => void) | undefined;
  const submitted: string[] = [];
  const options: TuiOptions = {
    noColor: true,
    locale: "en-US",
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    getMainSessionId: () => main,
    initialResult: { response: "Main answer" },
    readChildSessions: async () => list(),
    readChildSessionTranscript: async (sessionId) => transcript(sessionId),
    subscribeChildSessions: (listener) => {
      told = listener;
      return () => {
        told = undefined;
      };
    },
    subscribeSessionEvents: (callback) => {
      sink = callback;
      return () => {
        sink = undefined;
      };
    },
    submitPrompt: async (input) => {
      submitted.push(typeof input === "string" ? input : input.text);
      return { response: "Session shown as it is." };
    },
  };
  let outcome!: Promise<number>;
  await React.act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
  });
  const action = async (work: () => unknown) => {
    await React.act(async () => {
      await work();
    });
    for (let pass = 0; pass < 2; pass++) {
      await React.act(async () => {
        await terminal.flush();
      });
    }
  };
  await action(() => terminal.renderOnce());
  return {
    ...terminal,
    action,
    submitted,
    /** What the subscription of the interface is told when a session changes. */
    notify: (): void => told?.(),
    async expectText(pattern: RegExp): Promise<string> {
      // Markdown parsing runs in OpenTUI's worker. Wait for the visible result, rather than
      // assuming it finishes within a fixed number of paint frames.
      for (let attempt = 0; attempt < 100; attempt++) {
        const frame = terminal.captureCharFrame();
        if (pattern.test(frame)) return frame;
        await action(() => new Promise((resolve) => setTimeout(resolve, 10)));
      }
      const frame = terminal.captureCharFrame();
      assert.match(frame, pattern);
      return frame;
    },
    async click(id: string): Promise<void> {
      const target = terminal.renderer.root.findDescendantById(id);
      assert.ok(target, `Missing ${id}`);
      await action(() => terminal.mockMouse.click(target.x + 2, target.y));
    },
    async close(): Promise<void> {
      await React.act(async () => {
        terminal.renderer.destroy();
      });
      await outcome;
      environment.IS_REACT_ACT_ENVIRONMENT = false;
    },
  };
}

test("a click on a session opens its transcript; Enter switches to it and Escape goes back", async () => {
  let snapshot: TuiChildSessionsSnapshot = {
    items: [row(child, "Worker", "question"), row(child2, "Audit", "completed")],
    creator: { ...row(creator, "Main conversation", "running"), live: false },
  };
  const tui = await fixture(() => snapshot);
  try {
    // The section, under the subagents, counts what waits; the creator is the way back.
    const frame = await tui.expectText(/Sessions \(2\) · 1 question/);
    assert.match(frame, /waits for an answer/);
    assert.match(frame, /turn ended/);
    assert.match(frame, /↑ Main conversation/);
    const subagents = frame.indexOf("Subagents (0)");
    const sessions = frame.indexOf("Sessions (2)");
    assert.ok(subagents !== -1 && sessions > subagents, "the section sits under the subagents");

    // The transcript of the session, read-only, with the ways out.
    await tui.click(`session-${child}`);
    await tui.expectText(/background work is done/);
    const view = await tui.expectText(/Switch to this session/);
    assert.match(view, /Read-only · Esc to return, Enter to switch/);
    assert.match(view, /Worker · waits for an answer/);
    assert.doesNotMatch(view, /Main answer/);
    assert.deepEqual(tui.submitted, []);

    // Typing goes nowhere in the view; Enter switches to the session.
    await tui.action(() => tui.mockInput.typeText("not sent"));
    await tui.action(() => tui.mockInput.pressEnter());
    await tui.expectText(/Session shown as it is/);
    assert.deepEqual(tui.submitted, [`/resume ${child}`]);

    // Escape, in the view, goes back to the main conversation.
    await tui.click(`session-${child2}`);
    await tui.expectText(/Switch to this session/);
    await tui.action(async () => {
      tui.mockInput.pressEscape();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    const back = await tui.expectText(/Session shown as it is/);
    assert.doesNotMatch(back, /Switch to this session/);
    assert.deepEqual(tui.submitted, [`/resume ${child}`]);
  } finally {
    await tui.close();
  }
});

test("the way back switches to the creator, and the list follows a change told", async () => {
  let snapshot: TuiChildSessionsSnapshot = { items: [row(child, "Worker", "running")] };
  const tui = await fixture(() => snapshot);
  try {
    // A session that created sessions and was created by none: no way back yet.
    const first = await tui.expectText(/Sessions \(1\)/);
    assert.doesNotMatch(first, /↑/);
    // Another session was created, and this one turns out to have a creator. The interface
    // is told of the change, and reads the list a moment later.
    snapshot = {
      items: [row(child, "Worker", "running"), row(child2, "Audit", "approval")],
      creator: row(creator, "Main conversation", "completed"),
    };
    tui.notify();
    const frame = await tui.expectText(/Sessions \(2\) · 1 approval/);
    assert.match(frame, /↑ Main conversation/);
    await tui.click("session-creator");
    await tui.expectText(/Session shown as it is/);
    assert.deepEqual(tui.submitted, [`/resume ${creator}`]);
  } finally {
    await tui.close();
  }
});
