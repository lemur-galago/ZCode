import {
  ASK_USER_QUESTION_TOOL_NAME,
  createSessionEvent,
  SessionEventType,
  type SessionEvent,
} from "@zcode/contracts";
import { describe, expect, it } from "vitest";
import {
  attentionFromEvent,
  endsWithQuestion,
} from "../../src/cli-session-control/attention.js";
import {
  attentionText,
  createParentNotifier,
  turnEndText,
} from "../../src/cli-session-control/parent-notify.js";
import { CliRootTracker } from "../../src/cli-session-control/root-tracker.js";

// Local patch (child-session-attention): the state of the roots by session and the word to the
// creator of a session.

const child = "sess_child" as never;
let clock = 1_000;
const event = (type: SessionEventType, payload: Record<string, unknown> = {}): SessionEvent =>
  createSessionEvent(type, child, payload, { turnId: "turn" as never });
const started = () => event(SessionEventType.TurnStarted, { foregroundExecutionId: "execution" });
const complete = (response = "done", resultType = "success") =>
  event(SessionEventType.TurnComplete, { response, resultType });
const question = (text: string) =>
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
          options: [{ label: "yourpharm", description: "the test stand" }],
          question: text,
        },
      ],
    },
  });

function tracker(): CliRootTracker {
  const instance = new CliRootTracker({ now: () => clock });
  instance.track(child, false);
  return instance;
}

describe("root tracker", () => {
  it("follows a turn: running, waiting as a question, running, ended", () => {
    const events: string[] = [];
    const instance = tracker();
    instance.subscribe((change) => events.push(change.type));
    instance.onEvent(started());
    expect(instance.get(child)).toMatchObject({ status: "running" });
    instance.onEvent(question("Which stand?"));
    expect(instance.get(child)).toMatchObject({
      status: "needs_attention",
      attention: { kind: "question", message: "Which stand?" },
    });
    instance.onEvent(event(SessionEventType.PermissionResolved, { requestId: "request", decision: "modify" }));
    expect(instance.get(child)).toMatchObject({ status: "running" });
    expect(instance.get(child)?.attention).toBeUndefined();
    instance.onEvent(complete());
    expect(instance.get(child)).toMatchObject({ status: "idle", lastOutcome: "completed" });
    expect(events).toEqual(["change", "attention", "change", "turn_end"]);
  });

  it("keeps the state by session, the title of the events and the outcome of the last turn", () => {
    const instance = tracker();
    instance.onEvent(event(SessionEventType.SessionTitleUpdated, { title: "Stage 0", source: "custom" }));
    expect(instance.get(child)?.title).toBe("Stage 0");
    instance.onEvent(started());
    instance.onEvent(complete("", "cancelled"));
    expect(instance.get(child)).toMatchObject({ status: "idle", lastOutcome: "interrupted" });
    instance.onEvent(started());
    instance.onEvent(event(SessionEventType.TurnError, { message: "boom" }));
    expect(instance.get(child)).toMatchObject({ status: "idle", lastOutcome: "failed" });
    instance.forget(child);
    expect(instance.get(child)).toBeUndefined();
    expect(instance.all()).toEqual([]);
  });

  it("names an approval and keeps a root with a running turn running", () => {
    const instance = new CliRootTracker({ now: () => clock });
    instance.track(child, true);
    expect(instance.get(child)?.status).toBe("running");
    instance.onEvent(
      event(SessionEventType.PermissionRequested, {
        requestId: "request",
        toolCallId: "call",
        toolName: "Bash",
        riskLevel: "medium",
        reason: "Tool Bash requires approval",
        input: { command: "ls -la" },
      }),
    );
    expect(instance.get(child)?.attention).toEqual({ kind: "approval", message: "Bash: ls -la" });
    instance.onEvent(event(SessionEventType.PermissionDenied, { toolCallId: "call", reason: "no" }));
    expect(instance.get(child)?.status).toBe("running");
  });

  it("raises nothing for the events that raise nothing", () => {
    const instance = tracker();
    instance.onEvent(event(SessionEventType.ToolCallStarted, { toolCallId: "call", toolName: ASK_USER_QUESTION_TOOL_NAME }));
    instance.onEvent(event(SessionEventType.ModelStreaming, { kind: "text_delta", delta: "x" }));
    expect(instance.get(child)).toMatchObject({ status: "idle" });
    expect(attentionFromEvent(event(SessionEventType.ToolCallResult))).toBeUndefined();
    clock += 1;
  });

  // Local patch (child-sessions-panel): the panel of the interface lists the roots of the
  // process, so it hears of a root that joins and of one that leaves.
  it("tells the listeners when a root joins and when one leaves", () => {
    const heard: string[] = [];
    const instance = new CliRootTracker();
    instance.subscribe((change) => heard.push(`${change.type}:${change.sessionId}`));
    instance.track("sess_first", false);
    // A root that is known already joined before: nothing is said again.
    instance.track("sess_first", true);
    instance.track("sess_second", true);
    // A root that never joined did not leave.
    instance.forget("sess_never");
    instance.forget("sess_first");
    instance.forget("sess_first");
    expect(heard).toEqual(["change:sess_first", "change:sess_second", "change:sess_first"]);
    expect(instance.all().map((session) => session.sessionId)).toEqual(["sess_second"]);
  });
});

describe("question asked in plain text", () => {
  it("is recognized by the question mark of its last paragraph, and by nothing else", () => {
    expect(endsWithQuestion("Plan is ready. Жду да?")).toBe(true);
    expect(endsWithQuestion("Done.\n\nWhich stand should I use: yourpharm or medway?")).toBe(true);
    expect(endsWithQuestion("Done.\n\nWhich stand should I use? **")).toBe(true);
    expect(endsWithQuestion("Done. I wait for your yes.")).toBe(false);
    expect(endsWithQuestion("Is it fine? Then I continue.")).toBe(false);
    expect(endsWithQuestion("")).toBe(false);
    expect(endsWithQuestion(undefined)).toBe(false);
  });
});

describe("parent notifier", () => {
  const notify = (options: { creator?: string; waitedOn?: boolean; queue?: boolean }) => {
    const sent: string[] = [];
    const notifier = createParentNotifier({
      creatorOf: (sessionId) => (options.creator && sessionId === child ? options.creator : undefined),
      creator: (sessionId) =>
        options.queue === false
          ? { sessionId }
          : { sessionId, enqueueNotification: (text) => sent.push(text) },
      isWaitedOn: () => options.waitedOn === true,
    });
    return { notifier, sent };
  };
  const waiting = {
    sessionId: child,
    status: "needs_attention" as const,
    title: "Stage 0",
    updatedAt: 1,
    attention: { kind: "question" as const, message: 'Which stand: "yourpharm"?' },
  };

  it("tells the creator that its session waits, as a question, with the text of the question", () => {
    const { notifier, sent } = notify({ creator: "sess_parent" });
    notifier.onTrackedEvent({ type: "attention", sessionId: child, attention: waiting.attention, session: waiting });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('<session-event session="sess_child" title="Stage 0" event="needs_attention" attention="question">');
    // The text of the question is the text of the element: only the attributes quote a quote.
    expect(sent[0]).toContain('Which stand: "yourpharm"?</session-event>');
    expect(sent[0]).toContain("A session you created waits for the user: it asked a question.");
  });

  it("says nothing without a creator, to the session itself, while the creator waits in WaitSessions, or without a queue", () => {
    const attention = { kind: "question" as const, message: "Which stand?" };
    for (const options of [{}, { creator: child }, { creator: "sess_parent", waitedOn: true }, { creator: "sess_parent", queue: false }]) {
      const { notifier, sent } = notify(options);
      notifier.onTrackedEvent({ type: "attention", sessionId: child, attention, session: waiting });
      expect(sent).toEqual([]);
    }
    const { notifier, sent } = notify({ creator: "sess_parent" });
    notifier.onTrackedEvent({ type: "change", sessionId: child });
    expect(sent).toEqual([]);
  });

  it("tells the creator that the turn ended, and marks a text that may be a question", () => {
    const ended = { ...waiting, status: "idle" as const, lastOutcome: "completed" as const, lastOutcomeQuestion: true };
    expect(attentionText(waiting, { kind: "approval" })).toContain("waits for the user's approval of a tool call");
    const plain = turnEndText({ ...ended, lastOutcomeQuestion: false });
    expect(plain).toContain('event="turn_complete" status="completed"></session-event>');
    expect(plain).not.toContain("question=");
    expect(plain).toContain("you are told again when its turn ends, so do not poll it with WaitSessions");
    const marked = turnEndText(ended);
    expect(marked).toContain('status="completed" question="possible"');
    expect(marked).toContain("Its last text ends with a question mark");
    expect(turnEndText({ ...ended, lastOutcome: "failed", lastOutcomeQuestion: true })).toContain(
      'status="failed"',
    );
  });
});
