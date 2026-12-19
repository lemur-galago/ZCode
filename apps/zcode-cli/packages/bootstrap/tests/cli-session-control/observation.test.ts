import {
  ASK_USER_QUESTION_TOOL_NAME,
  createSessionEvent,
  SessionEventType,
  type SessionEvent,
} from "@zcode/contracts";
import { describe, expect, it } from "vitest";
import { CliOperationObservations } from "../../src/cli-session-control/observation.js";

const operation = {
  session: { kind: "cli" as const, workspacePath: "/workspace", sessionId: "session" },
  commandId: "command",
};
const turn = { turnId: "turn" as never };
const event = (type: SessionEventType, payload: Record<string, unknown>): SessionEvent =>
  createSessionEvent(type, operation.session.sessionId as never, payload, turn);
// The real TurnStarted names the input it belongs to; the later events are found by the turn.
const turnStarted = () =>
  event(SessionEventType.TurnStarted, { foregroundExecutionId: "execution", inputId: "command" });
const questionRequested = (question: string) =>
  event(SessionEventType.PermissionRequested, {
    requestId: "request",
    toolCallId: "call",
    toolName: ASK_USER_QUESTION_TOOL_NAME,
    riskLevel: "low",
    reason: "Tool AskUserQuestion requires user interaction",
    input: {
      questions: [
        {
          header: "Stand",
          multiSelect: false,
          options: [
            { label: "yourpharm", description: "the test stand" },
            { label: "medway", description: "the production stand" },
          ],
          question,
        },
      ],
    },
  });

describe("CLI operation feed", () => {
  it("cannot query another session by a known command id", () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(operation);
    observations.update(input, "completed");
    expect(
      observations.open(
        { ...operation, session: { ...operation.session, sessionId: "other" } },
        new AbortController().signal,
      ).initial.status,
    ).toBe("unknown");
  });

  it("retains the event between open and iteration and closes pending next", async () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(operation);
    const feed = observations.open(operation, new AbortController().signal);
    observations.update(input, "completed");
    const iterator = feed.updates[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({
      type: "snapshot",
      snapshot: { status: "completed", revision: 1 },
    });
    const pending = iterator.next();
    await feed.close();
    await feed.close();
    expect(await pending).toMatchObject({ done: true });
    expect(input.listeners.size).toBe(0);
  });

  it("invalidates a slow observer instead of accumulating an unbounded buffer", async () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(operation);
    const feed = observations.open(operation, new AbortController().signal);
    for (let index = 0; index < 100; index++)
      observations.update(input, index % 2 ? "running" : "needs_attention");
    const iterator = feed.updates[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: "invalidated" });
    expect(await iterator.next()).toMatchObject({ done: true });
    await feed.close();
  });

  // The reference of the operation as its type asks for it, with the id of its session.
  const reference = { ...operation, sessionId: operation.session.sessionId };
  // Local patch (child-session-attention): a question waits as a question. It waits in the
  // permission channel, so before the patch it was reported with the kind of an approval, and
  // the kind "question" showed for the milliseconds between the answer and the tool result.
  it("reports a waiting question as a question with the text of the question", () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(reference);
    observations.onEvent(turnStarted());
    observations.onEvent(
      questionRequested("Which stand should the schema be checked on: yourpharm or medway?"),
    );
    expect(input.snapshot).toMatchObject({
      status: "needs_attention",
      attention: {
        kind: "question",
        message: "Which stand should the schema be checked on: yourpharm or medway?",
      },
    });
    expect(observations.attentionForSession(operation.session.sessionId)).toEqual({
      kind: "question",
      message: "Which stand should the schema be checked on: yourpharm or medway?",
    });
  });

  it("names the tool of an approval and cuts a long text to a hundred characters", () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(reference);
    observations.onEvent(turnStarted());
    observations.onEvent(
      event(SessionEventType.PermissionRequested, {
        requestId: "request",
        toolCallId: "call",
        toolName: "Bash",
        riskLevel: "medium",
        reason: "Tool Bash requires approval",
        input: { command: "ls -la" },
      }),
    );
    expect(input.snapshot.attention?.kind).toBe("approval");
    expect(input.snapshot.attention?.message).toContain("Bash");
    expect(input.snapshot.attention?.message).toContain("ls -la");

    observations.onEvent(event(SessionEventType.PermissionResolved, { requestId: "request", decision: "allow" }));
    const long = `${"Which stand should the schema be checked on? ".repeat(6)}`;
    observations.onEvent(questionRequested(long));
    expect(observations.attentionForSession(operation.session.sessionId)?.kind).toBe("question");
    expect(observations.attentionForSession(operation.session.sessionId)?.message?.length).toBe(
      100,
    );
  });

  it("does not raise attention again for the tool call that follows an answered question", () => {
    const observations = new CliOperationObservations("owner");
    const input = observations.register(reference);
    observations.onEvent(turnStarted());
    observations.onEvent(questionRequested("Which stand?"));
    observations.onEvent(
      event(SessionEventType.PermissionResolved, { requestId: "request", decision: "modify" }),
    );
    observations.onEvent(
      event(SessionEventType.ToolCallStarted, { toolCallId: "call", toolName: ASK_USER_QUESTION_TOOL_NAME }),
    );
    expect(input.snapshot.status).toBe("running");
    expect(input.snapshot.attention).toBeUndefined();
    expect(observations.attentionForSession(operation.session.sessionId)).toBeUndefined();
  });

  it("tells whether a session is watched through an open feed", async () => {
    const observations = new CliOperationObservations("owner");
    observations.register(reference);
    expect(observations.isObserved(operation.session.sessionId)).toBe(false);
    const feed = observations.open(reference, new AbortController().signal);
    expect(observations.isObserved(operation.session.sessionId)).toBe(true);
    await feed.close();
    expect(observations.isObserved(operation.session.sessionId)).toBe(false);
  });
});
