import { describe, expect, it } from "vitest";
import {
  createSessionId,
  modelMessageContentToText,
  SessionEventType,
  type ModelEvent,
  type ModelInputMessage,
  type ModelRequest,
  type SessionStorePort,
  type ToolExecutionContext,
} from "@zcode/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createRecordingMessageStore } from "./runtime-output-token-continuation-test-helpers.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { STEP_INTERRUPTED_FINISH } from "../src/runtime/methods/turn-step-interrupt.js";

// Local patch (terminal-steer-send-now): "send now" for a queued input cuts the
// step in flight short and delivers THAT input into the SAME turn: no Stop, no
// interrupt marker, one TurnComplete(success) at the end. The other queued
// inputs keep their places.

const INTERRUPT_MARKER = "[Request interrupted by user]";
const USAGE = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

const userTexts = (messages: readonly ModelInputMessage[]) =>
  messages
    .filter((message) => message.role === "user")
    .map((message) => modelMessageContentToText(message.content))
    .filter((text) => !text.startsWith("<system-reminder>"));

const lastText = (messages: readonly ModelInputMessage[], role: ModelInputMessage["role"]) => {
  const matching = messages.filter((message) => message.role === role);
  return matching.length === 0
    ? undefined
    : modelMessageContentToText(matching.at(-1)!.content);
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
}

async function waitForAbort(signal?: AbortSignal): Promise<void> {
  if (!signal || signal.aborted) return;
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function textStream(id: string, text: string): ModelEvent[] {
  return [
    { id, type: "text_start" } as ModelEvent,
    { id, type: "text_delta", text } as ModelEvent,
    { id, type: "text_end" } as ModelEvent,
    { type: "finish", finishReason: "stop", usage: USAGE } as ModelEvent,
  ];
}

async function queueGuide(
  runtime: ReturnType<typeof createTestAgentRuntime>,
  input: string,
): Promise<string> {
  const queued = await runtime.steerTurn({ input, delivery: "guide" });
  if (queued.kind !== "queued") throw new Error(`the input was not queued: ${queued.kind}`);
  return queued.pendingInputId;
}

const drainedInputIds = (
  events: readonly { type: string; payload: unknown }[],
): string[][] =>
  events
    .filter((event) => event.type === SessionEventType.TurnSteerDrained)
    .map((event) => (event.payload as { pendingInputIds: string[] }).pendingInputIds);

describe("send now for a queued input", () => {
  it("cuts the model request short, keeps its text and goes on with the same turn", async () => {
    const sessionId = createSessionId("steer-send-now-model-step");
    const eventStore = createTestSessionEventStore();
    const store = createRecordingMessageStore();
    const firstStreamStarted = deferred<void>();
    const requests: ModelRequest[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", modelStreaming: "on", titleGeneration: { enabled: false } },
      {
        eventStore,
        sessionStore: store as unknown as SessionStorePort,
        modelFactory: createTestModelFactory({
          async generateText() {
            throw new Error("the main turn streams");
          },
          async *streamText(request) {
            requests.push(request);
            if (requests.length === 1) {
              yield { id: "first", type: "text_start" } as ModelEvent;
              yield { id: "first", type: "text_delta", text: "partial answer" } as ModelEvent;
              firstStreamStarted.resolve();
              await waitForAbort(request.abortSignal);
              throw Object.assign(new Error("aborted"), { name: "AbortError" });
            }
            yield* textStream("second", "done after the input");
          },
        }),
      },
    );
    try {
      const turn = runtime.executeTurn("first prompt");
      await firstStreamStarted.promise;
      const pendingInputId = await queueGuide(runtime, "queued input");
      expect(runtime.interruptActiveStepForSteer({ pendingInputId })).toEqual({ kind: "interrupting" });

      await expect(turn).resolves.toMatchObject({ response: "done after the input" });
    } finally {
      runtime.beginShutdown();
    }

    // Two requests of ONE turn: the second one carries the kept text and the input.
    expect(requests).toHaveLength(2);
    expect(userTexts(requests[1]!.messages)).toEqual(["first prompt", "queued input"]);
    expect(lastText(requests[1]!.messages, "assistant")).toBe("partial answer");
    expect(lastText(requests[1]!.messages, "user")).toBe("queued input");

    const events = await eventStore.getEvents(sessionId);
    const types = events.map((event) => event.type);
    expect(types).not.toContain(SessionEventType.TurnError);
    expect(types.filter((type) => type === SessionEventType.TurnStarted)).toHaveLength(1);
    expect(types.at(-1)).toBe(SessionEventType.TurnComplete);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
    expect(types.filter((type) => type === SessionEventType.TurnSteerDrained)).toHaveLength(1);
    // The streamed message that was cut is closed for the clients: two finish
    // events for two assistant messages (the second one ends by itself).
    const finishes = events.filter(
      (event) =>
        event.type === SessionEventType.ModelStreaming &&
        (event.payload as { kind?: string }).kind === "finish",
    );
    expect(finishes).toHaveLength(2);

    // The cut step is a completed assistant message without an error or a marker.
    const assistants = store.savedMessages.filter((message) => message.role === "assistant");
    expect(assistants.map((message) => message.finish)).toEqual([
      STEP_INTERRUPTED_FINISH,
      "stop",
    ]);
    expect(assistants[0]!.error).toBeUndefined();
    const storedTexts = store.savedParts
      .filter((part) => part.messageID === assistants[0]!.id && part.type === "text")
      .map((part) => part.text);
    expect(storedTexts.join("")).toBe("partial answer");
    expect(
      store.savedParts.some(
        (part) =>
          typeof part.text === "string" &&
          part.text.includes(INTERRUPT_MARKER),
      ),
    ).toBe(false);
  });

  it("keeps the reasoning that arrived when the request is cut before any text", async () => {
    const sessionId = createSessionId("steer-send-now-reasoning-step");
    const eventStore = createTestSessionEventStore();
    const store = createRecordingMessageStore();
    const firstStreamStarted = deferred<void>();
    const requests: ModelRequest[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", modelStreaming: "on", titleGeneration: { enabled: false } },
      {
        eventStore,
        sessionStore: store as unknown as SessionStorePort,
        modelFactory: createTestModelFactory({
          async generateText() {
            throw new Error("the main turn streams");
          },
          async *streamText(request) {
            requests.push(request);
            if (requests.length === 1) {
              yield { id: "thought", type: "reasoning_start" } as ModelEvent;
              yield {
                id: "thought",
                type: "reasoning_delta",
                text: "thinking about it",
              } as ModelEvent;
              firstStreamStarted.resolve();
              await waitForAbort(request.abortSignal);
              throw Object.assign(new Error("aborted"), { name: "AbortError" });
            }
            yield* textStream("second", "done after the input");
          },
        }),
      },
    );
    try {
      const turn = runtime.executeTurn("first prompt");
      await firstStreamStarted.promise;
      const pendingInputId = await queueGuide(runtime, "queued input");
      expect(runtime.interruptActiveStepForSteer({ pendingInputId })).toEqual({ kind: "interrupting" });
      await expect(turn).resolves.toMatchObject({ response: "done after the input" });
    } finally {
      runtime.beginShutdown();
    }

    expect(requests).toHaveLength(2);
    expect(lastText(requests[1]!.messages, "user")).toBe("queued input");
    const events = await eventStore.getEvents(sessionId);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
    const cutMessage = store.savedMessages.find((message) => message.role === "assistant");
    expect(cutMessage).toMatchObject({ error: undefined, finish: STEP_INTERRUPTED_FINISH });
    expect(
      store.savedParts
        .filter((part) => part.messageID === cutMessage!.id && part.type === "reasoning")
        .map((part) => part.text),
    ).toEqual(["thinking about it"]);
  });

  it("delivers only the input the send now named; the rest follow at the next boundary", async () => {
    // Regression (2026-12-01): naming the second input delivered the first one
    // as well. The drain after the cut must take only the named input; the
    // others keep their places in the queue.
    const sessionId = createSessionId("steer-send-now-one-of-two");
    const eventStore = createTestSessionEventStore();
    const firstStreamStarted = deferred<void>();
    const requests: ModelRequest[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", modelStreaming: "on", titleGeneration: { enabled: false } },
      {
        eventStore,
        modelFactory: createTestModelFactory({
          async generateText() {
            throw new Error("the main turn streams");
          },
          async *streamText(request) {
            requests.push(request);
            if (requests.length === 1) {
              yield { id: "first", type: "text_start" } as ModelEvent;
              yield { id: "first", type: "text_delta", text: "partial answer" } as ModelEvent;
              firstStreamStarted.resolve();
              await waitForAbort(request.abortSignal);
              throw Object.assign(new Error("aborted"), { name: "AbortError" });
            }
            yield* textStream(
              `step-${requests.length}`,
              requests.length === 2 ? "after the second input" : "done",
            );
          },
        }),
      },
    );
    let firstId: string | undefined;
    let secondId: string | undefined;
    try {
      const turn = runtime.executeTurn("first prompt");
      await firstStreamStarted.promise;
      firstId = await queueGuide(runtime, "first queued input");
      secondId = await queueGuide(runtime, "second queued input");
      // The user names the second one.
      expect(runtime.interruptActiveStepForSteer({ pendingInputId: secondId })).toEqual({
        kind: "interrupting",
      });
      await expect(turn).resolves.toMatchObject({ response: "done" });
    } finally {
      runtime.beginShutdown();
    }

    // The request after the cut carries only the named input.
    expect(requests).toHaveLength(3);
    expect(userTexts(requests[1]!.messages)).toEqual(["first prompt", "second queued input"]);
    // The first input kept its place and follows at the next boundary.
    expect(userTexts(requests[2]!.messages)).toEqual([
      "first prompt",
      "second queued input",
      "first queued input",
    ]);

    const events = await eventStore.getEvents(sessionId);
    expect(drainedInputIds(events)).toEqual([[secondId], [firstId]]);
    const types = events.map((event) => event.type);
    expect(types).not.toContain(SessionEventType.TurnError);
    expect(types.filter((type) => type === SessionEventType.TurnStarted)).toHaveLength(1);
    expect(types.at(-1)).toBe(SessionEventType.TurnComplete);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
  });

  it("cuts a running tool short, delivers the input and goes on with the same turn", async () => {
    const sessionId = createSessionId("steer-send-now-tool-step");
    const eventStore = createTestSessionEventStore();
    const registry = createToolRegistry();
    const toolStarted = deferred<void>();
    const toolAborted = deferred<void>();
    registry.register({
      inputSchema: {},
      metadata: {
        concurrentSafe: true,
        destructive: false,
        name: "LongRunningTool",
        needsApproval: false,
        readOnly: false,
        riskLevel: "low",
        sideEffectScope: "none",
      },
      handler: async (_input: unknown, context: ToolExecutionContext) => {
        toolStarted.resolve();
        await waitForAbort(context.abortSignal);
        toolAborted.resolve();
        throw new Error("tool cancelled");
      },
    });
    const requests: ModelRequest[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", titleGeneration: { enabled: false }, workingDirectory: "/tmp/steer-send-now" },
      {
        eventStore,
        toolRegistry: registry,
        modelFactory: createTestModelFactory({
          async generateText(request) {
            requests.push(request);
            if (requests.length === 1) {
              return {
                finishReason: "tool-calls",
                providerMetadata: undefined,
                text: "",
                toolCalls: [{ id: "call-long", name: "LongRunningTool", input: {} }],
                usage: USAGE,
              };
            }
            return {
              finishReason: "stop",
              providerMetadata: undefined,
              text: "done after the input",
              usage: USAGE,
            };
          },
        }),
      },
    );
    try {
      const turn = runtime.executeTurn("run the tool");
      await toolStarted.promise;
      const pendingInputId = await queueGuide(runtime, "queued input");
      expect(runtime.interruptActiveStepForSteer({ pendingInputId })).toEqual({ kind: "interrupting" });
      await toolAborted.promise;

      await expect(turn).resolves.toMatchObject({ response: "done after the input" });
    } finally {
      runtime.beginShutdown();
    }

    expect(requests).toHaveLength(2);
    expect(lastText(requests[1]!.messages, "user")).toBe("queued input");
    expect(userTexts(requests[1]!.messages)).toEqual(["run the tool", "queued input"]);
    // The model learns that the tool did not finish, not that the user stopped it.
    const toolResult = lastText(requests[1]!.messages, "tool");
    expect(toolResult).toMatch(/cancelled/i);
    expect(toolResult).not.toMatch(/STOP what you are doing/);

    const events = await eventStore.getEvents(sessionId);
    const types = events.map((event) => event.type);
    expect(types).not.toContain(SessionEventType.TurnError);
    expect(types.filter((type) => type === SessionEventType.TurnStarted)).toHaveLength(1);
    expect(types.at(-1)).toBe(SessionEventType.TurnComplete);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
    expect(types.filter((type) => type === SessionEventType.TurnSteerDrained)).toHaveLength(1);
  });

  it("cuts a running tool short and delivers only the input the send now named", async () => {
    // Regression (2026-12-01): the drain after a cut tool batch is the one that
    // follows the settled batch; it must take only the named input as well.
    const sessionId = createSessionId("steer-send-now-tool-step-one-of-two");
    const eventStore = createTestSessionEventStore();
    const registry = createToolRegistry();
    const toolStarted = deferred<void>();
    const toolAborted = deferred<void>();
    registry.register({
      inputSchema: {},
      metadata: {
        concurrentSafe: true,
        destructive: false,
        name: "LongRunningTool",
        needsApproval: false,
        readOnly: false,
        riskLevel: "low",
        sideEffectScope: "none",
      },
      handler: async (_input: unknown, context: ToolExecutionContext) => {
        toolStarted.resolve();
        await waitForAbort(context.abortSignal);
        toolAborted.resolve();
        throw new Error("tool cancelled");
      },
    });
    const requests: ModelRequest[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", titleGeneration: { enabled: false }, workingDirectory: "/tmp/steer-send-now" },
      {
        eventStore,
        toolRegistry: registry,
        modelFactory: createTestModelFactory({
          async generateText(request) {
            requests.push(request);
            if (requests.length === 1) {
              return {
                finishReason: "tool-calls",
                providerMetadata: undefined,
                text: "",
                toolCalls: [{ id: "call-long", name: "LongRunningTool", input: {} }],
                usage: USAGE,
              };
            }
            return {
              finishReason: "stop",
              providerMetadata: undefined,
              text: requests.length === 2 ? "after the second input" : "done",
              usage: USAGE,
            };
          },
        }),
      },
    );
    let firstId: string | undefined;
    let secondId: string | undefined;
    try {
      const turn = runtime.executeTurn("run the tool");
      await toolStarted.promise;
      firstId = await queueGuide(runtime, "first queued input");
      secondId = await queueGuide(runtime, "second queued input");
      expect(runtime.interruptActiveStepForSteer({ pendingInputId: secondId })).toEqual({
        kind: "interrupting",
      });
      await toolAborted.promise;

      await expect(turn).resolves.toMatchObject({ response: "done" });
    } finally {
      runtime.beginShutdown();
    }

    expect(requests).toHaveLength(3);
    expect(userTexts(requests[1]!.messages)).toEqual(["run the tool", "second queued input"]);
    expect(userTexts(requests[2]!.messages)).toEqual([
      "run the tool",
      "second queued input",
      "first queued input",
    ]);

    const events = await eventStore.getEvents(sessionId);
    expect(drainedInputIds(events)).toEqual([[secondId], [firstId]]);
    const types = events.map((event) => event.type);
    expect(types).not.toContain(SessionEventType.TurnError);
    expect(types.filter((type) => type === SessionEventType.TurnStarted)).toHaveLength(1);
    expect(types.at(-1)).toBe(SessionEventType.TurnComplete);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
  });

  it("rejects a send now that has nothing to deliver and changes nothing", async () => {
    const sessionId = createSessionId("steer-send-now-rejected");
    const eventStore = createTestSessionEventStore();
    const firstStreamStarted = deferred<void>();
    const release = deferred<void>();
    const runtime = createTestAgentRuntime(
      sessionId,
      { mode: "yolo", modelStreaming: "on", titleGeneration: { enabled: false } },
      {
        eventStore,
        modelFactory: createTestModelFactory({
          async generateText() {
            return { text: "done", finishReason: "stop", usage: USAGE };
          },
          async *streamText(request) {
            firstStreamStarted.resolve();
            await release.promise;
            yield* textStream("first", "done");
          },
        }),
      },
    );
    let pendingInputId: string | undefined;
    try {
      expect(runtime.interruptActiveStepForSteer({ pendingInputId: "missing" })).toEqual({
        kind: "rejected",
        reason: "no_active_turn",
      });
      const turn = runtime.executeTurn("first prompt");
      await firstStreamStarted.promise;
      // A turn is running, but nothing is waiting in its queue.
      expect(runtime.interruptActiveStepForSteer({ pendingInputId: "missing" })).toEqual({
        kind: "rejected",
        reason: "no_pending_input",
      });
      // Regression (2026-12-01): an input is waiting, but the named id is not in
      // the queue: refused as well, and the waiting input and the request in
      // flight are left alone.
      pendingInputId = await queueGuide(runtime, "queued input");
      expect(runtime.interruptActiveStepForSteer({ pendingInputId: "missing" })).toEqual({
        kind: "rejected",
        reason: "no_pending_input",
      });
      release.resolve();
      await expect(turn).resolves.toMatchObject({ response: "done" });
    } finally {
      runtime.beginShutdown();
    }
    const events = await eventStore.getEvents(sessionId);
    expect(events.at(-1)!.payload).toMatchObject({ resultType: "success" });
    // The queued input was delivered by the ordinary boundary, not by the refused send now.
    expect(drainedInputIds(events)).toEqual([[pendingInputId]]);
  });
});
