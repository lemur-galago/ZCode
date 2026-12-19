import { describe, expect, it } from "vitest";
import { createMessageId, createPartId, type MessageWithParts } from "@zcode/contracts";
import { childSessionState, createdSessionIds } from "../../src/app/child-sessions-observation.js";
import {
  linkCreator,
  liveSessionsOf,
  registerLiveSessions,
} from "../../src/cli-session-control/live-sessions.js";

// Local patch (child-sessions-panel): the state of a session for the panel, the sessions a
// transcript says were created, the registry of the live roots and the creator link.

const sessionId = "sess_main" as never;
const created = JSON.stringify({
  requestId: "create",
  creation: "created",
  session: { kind: "cli", workspacePath: "/work", sessionId: "sess_created" },
});

function toolCall(tool: string, output: string, status: "completed" | "running" = "completed") {
  const messageID = createMessageId();
  return {
    info: { id: messageID, role: "assistant", sessionId, time: { created: 1 } },
    parts: [
      {
        id: createPartId(),
        sessionID: sessionId,
        messageID,
        type: "tool",
        callID: `call-${tool}`,
        tool,
        state:
          status === "completed"
            ? { status, input: {}, output, title: tool, metadata: {}, time: { start: 1, end: 2 } }
            : { status, input: {}, time: { start: 1 } },
      },
    ],
  } as unknown as MessageWithParts;
}

describe("child sessions", () => {
  it("names the state of a session from what the tracker knows of it", () => {
    expect(childSessionState(undefined)).toBe("offline");
    expect(childSessionState({ sessionId: "s", status: "running", updatedAt: 1 })).toBe("running");
    expect(
      childSessionState({
        sessionId: "s",
        status: "needs_attention",
        attention: { kind: "question" },
        updatedAt: 1,
      }),
    ).toBe("question");
    expect(
      childSessionState({
        sessionId: "s",
        status: "needs_attention",
        attention: { kind: "approval" },
        updatedAt: 1,
      }),
    ).toBe("approval");
    const idle = { sessionId: "s", status: "idle" as const, updatedAt: 1 };
    expect(childSessionState(idle)).toBe("idle");
    expect(childSessionState({ ...idle, lastOutcome: "completed" })).toBe("completed");
    expect(childSessionState({ ...idle, lastOutcome: "interrupted" })).toBe("interrupted");
    expect(childSessionState({ ...idle, lastOutcome: "failed" })).toBe("failed");
  });

  it("reads the created sessions off the results of CreateSession and ForkSession alone", () => {
    expect(createdSessionIds([toolCall("CreateSession", created)])).toEqual(["sess_created"]);
    // A result that is not the object of the control names the session in its text.
    expect(createdSessionIds([toolCall("ForkSession", "Forked session sess_from_text.")])).toEqual([
      "sess_from_text",
    ]);
    expect(
      createdSessionIds([
        // A call that has not returned names no session.
        toolCall("CreateSession", created, "running"),
        // Another tool that speaks of a session did not create it.
        toolCall("SendToSession", created),
        // A result that names no session.
        toolCall("CreateSession", JSON.stringify({ creation: "unknown", reason: "no owner" })),
        toolCall("CreateSession", created),
        toolCall("CreateSession", created),
      ]),
    ).toEqual(["sess_created"]);
    expect(createdSessionIds([])).toEqual([]);
  });

  it("finds the live roots of a family through the control object every app of it holds", () => {
    const control = {};
    expect(liveSessionsOf(control)).toBeUndefined();
    expect(liveSessionsOf(undefined)).toBeUndefined();
    expect(liveSessionsOf("control")).toBeUndefined();
    // A stand-in for an app: the registry moves it, and reads nothing off it.
    const app = { sessionId: "sess_main" } as never;
    const focused: string[] = [];
    const listeners = new Set<() => void>();
    registerLiveSessions(control, {
      roots: () => [{ app, owned: false }],
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      focus: (sessionId) => focused.push(sessionId),
    });
    const live = liveSessionsOf(control)!;
    expect(live.roots()).toEqual([{ app, owned: false }]);
    const heard: string[] = [];
    const stop = live.subscribe(() => heard.push("first"));
    live.subscribe(() => heard.push("second"));
    for (const listener of listeners) listener();
    stop();
    for (const listener of listeners) listener();
    expect(heard).toEqual(["first", "second", "second"]);
    live.focus("sess_main");
    expect(focused).toEqual(["sess_main"]);
  });

  it("writes the creator to the row of the session, and lets a refusing store go", async () => {
    const written: unknown[] = [];
    await linkCreator(
      { updateSession: async (input) => (written.push(input), {} as never) },
      "sess_child" as never,
      "sess_main",
    );
    expect(written).toEqual([{ id: "sess_child", createdBySessionID: "sess_main" }]);
    await expect(
      linkCreator(
        {
          updateSession: async () => {
            throw new Error("no such session yet");
          },
        },
        "sess_child" as never,
        "sess_main",
      ),
    ).resolves.toBeUndefined();
  });
});
