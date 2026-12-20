import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi, onTestFailed } from "vitest";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import {
  createMessageId,
  createPartId,
  createSessionId,
  type MessageId,
  type CollaborationMode,
  type PermissionBrokerResult,
  type SessionId,
  type ModelRequest,
  type ModelResult,
} from "@zcode/contracts";
import type { CliTrustedContext } from "@zcode/session-control/contracts";
import type { ZCodeApp, ZCodeAppOptions } from "../../src/app/types.js";
import { projectIdFromDirectory } from "../../src/app/paths.js";
// Local patch (child-session-model): a registry with a second model, for a main session that
// switches to another model.
import {
  createRegistryBackedTestApp,
  createTestProviderRegistry,
} from "../helpers/registry-backed-test-app.js";
import { createCliSessionControlRuntime } from "../../src/cli-session-control/module.js";
// Local patch (child-sessions-panel).
import { liveSessionsOf } from "../../src/cli-session-control/live-sessions.js";
import type {
  CliRootAppRequest,
  CliSessionControlRuntimeOptions,
} from "../../src/cli-session-control/contract.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const answer: ModelResult = {
  text: "done",
  finishReason: "stop",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
};
// Local patch (child-session-attention): a model answer that calls a tool, and the request texts
// of one run, to tell the turn of a session from the turn that a notification woke.
const toolAnswer = (id: string, name: string, input: Record<string, unknown>): ModelResult => ({
  text: "",
  finishReason: "tool-calls",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  toolCalls: [{ id, name, input }],
});
function userTexts(request: ModelRequest): string {
  return request.messages
    .filter((message) => message.role === "user")
    .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)))
    .join("\n");
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

// Local patch (child-session-attention): one turn of the main session, to the end. A creator
// that is told about its session has made a turn before - the tool call happens inside one.
async function runCreatorTurn(f: { caller: ZCodeApp }) {
  const admission = await f.caller.sendInput("creator turn");
  if (admission.kind === "started_turn") await admission.completion;
}

async function fixture(
  generateText: (
    request: ModelRequest,
    execution: { providerId: string; modelId: string },
  ) => Promise<ModelResult>,
  limits?: CliSessionControlRuntimeOptions["limits"],
  provenance: "new-independent-root" | "unverified-history" = "unverified-history",
  // Local patch (child-session-attention): the mode of the main session, which a new root
  // starts in. The stable fork is refused from a root in yolo (a rule of upstream), so the tests
  // of the fork run the main session in build.
  mainMode: CollaborationMode = "yolo",
  // What the Apps of the fixture are built with on top of the defaults - a permission broker
  // that waits, for a session that needs attention.
  // Local patch (child-session-model): and a registry with more than the one model of the
  // fixture, for a main session that switches to another model.
  appOptions: Pick<ZCodeAppOptions, "permissionBroker"> &
    Partial<Pick<ZCodeAppOptions, "providerRegistry">> = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "zcode-cli-control-"));
  const store = await createSqliteSessionStore({ dbPath: join(cwd, "sessions.sqlite") });
  cleanup.push(async () => {
    store.close();
    // Local patch (windows-workspace-tests): a process that ran in the fixture directory (git for
    // the project context, a plugin host) keeps it as its working directory until the host has
    // finished tearing it down, which outlives the close of the Apps the test awaited, and Windows
    // refuses to remove such a directory with EBUSY. The retries are what Node offers for it.
    await rm(cwd, { force: true, maxRetries: 20, recursive: true, retryDelay: 50 });
  });
  const events: Array<{ type: string; sessionId: string; turnId?: string; payload: unknown }> = [];
  onTestFailed(() => {
    process.stderr.write(JSON.stringify(events, null, 2) + "\n");
  });
  const createRootApp = vi.fn(async (input: CliRootAppRequest) => {
    const app = await createRegistryBackedTestApp({
      permissionBroker: appOptions.permissionBroker,
      ...(appOptions.providerRegistry ? { providerRegistry: appOptions.providerRegistry } : {}),
      env: { ZCODE_STORAGE_DIR: cwd },
      skipUserConfig: true,
      sessionId: input.sessionId,
      sessionStore: store,
      traceContext: input.traceContext,
      resume: input.resume,
      modelExecutor: { generateText },
      eventSink: {
        onSessionEvent(event) {
          if (
            [
              "turn_started",
              "turn_complete",
              "turn_error",
              "turn_steer_queued",
              "turn_steer_drained",
              "turn_steer_discarded",
              "session_input_promoted",
            ].includes(event.type)
          )
            events.push({
              type: event.type,
              sessionId: event.sessionId,
              turnId: event.turnId,
              payload: event.payload,
            });
        },
      },
      configuredDefaultModelSelection: { providerId: "zai", modelId: "glm-4.6" },
      runtimeConfig: {
        workingDirectory: input.cwd,
        taskType: input.resume ? "fork" : "interactive",
        // Local patch (child-session-attention): as the factory of the App does, the mode the
        // manager asks for is the mode the new root starts in.
        ...(input.mode ? { mode: input.mode } : {}),
        // Local patch (child-session-model): as the factory of the App does, the selection the
        // manager names is the one the new root starts on.
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
      },
    });
    if (input.model) await app.setModel(input.model);
    return app;
  });
  const workspace = { kind: "cli" as const, workspacePath: cwd };
  const manager = createCliSessionControlRuntime({
    workspace,
    sessionStore: store,
    createRootApp,
    limits,
  });
  cleanup.push(() => manager.close());
  const caller = await createRootApp({
    sessionId: createSessionId(),
    cwd,
    resume: false,
  });
  // Local patch (child-session-attention): the caller may run in any mode; the new root starts
  // in that mode too, see the tests of the inherited mode below.
  await caller.setMode(mainMode);
  manager.attachRoot(caller, provenance);
  cleanup.push(async () => {
    await manager.close();
    await caller.close?.();
  });
  const ctx: CliTrustedContext = {
    callerId: "test-caller",
    rootSession: { ...workspace, sessionId: caller.sessionId },
    allowedScopes: [workspace],
    traceId: caller.traceId,
  };
  return { manager, ctx, cwd, store, createRootApp, caller, events };
}

describe("CLI session control runtime", () => {
  it("creates an independent root, admits once and waits for the matching real execution", async () => {
    const entered = deferred<void>();
    const finish = deferred<ModelResult>();
    const f = await fixture(async () => {
      entered.resolve();
      return await finish.promise;
    });
    // Local patch (upstream-stale-tests): spec 0.14 removed `cwd` from CreateSession, and the
    // strict input schema rejects it ("Unrecognized key") - the only legal workspace is the
    // caller's bound one, which this test still checks as the directory of the created session.
    // The inputs below follow suit.
    const input = { prompt: "first request", requestId: "create-one" };
    const created = await f.manager.control.createSession(f.ctx, input);
    expect(created).toMatchObject({
      creation: "created",
      firstInput: "accepted",
      delivery: "start_now",
    });
    await entered.promise;
    expect(await f.manager.control.createSession(f.ctx, input)).toEqual(created);
    expect(f.createRootApp).toHaveBeenCalledTimes(2);
    const session = await f.store.getSession(created.session!.sessionId as SessionId);
    expect(session).toMatchObject({ taskType: "interactive", directory: f.cwd });
    expect(session?.parentID).toBeUndefined();
    // Local patch (child-session-attention): the new root is asked for in the mode of the caller.
    expect(f.createRootApp.mock.calls[1]![0]).toMatchObject({ mode: "yolo" });
    expect(
      await f.manager.control.waitSessions(f.ctx, {
        operations: [created.operation!],
        mode: "all",
        timeoutMs: 0,
      }),
    ).toMatchObject({ status: "timed_out", operations: [{ status: "running" }] });
    const waited = f.manager.control.waitSessions(f.ctx, {
      operations: [created.operation!],
      mode: "all",
    });
    finish.resolve(answer);
    expect(await waited).toMatchObject({
      status: "completed",
      operations: [{ status: "completed" }],
    });
    const read = await f.manager.control.readSession(f.ctx, {
      session: created.session!,
      view: "messages",
    });
    expect(read.view).toBe("messages");
    if (read.view === "messages")
      expect(read.messages.some((message) => message.text === "done")).toBe(true);
    await expect(
      f.manager.control.createSession(f.ctx, { ...input, prompt: "changed" }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  // Local patch (child-session-model): a session created without a model starts on the selection
  // of the main session - its model and its reasoning level. It started on the default the roots
  // are made with, which the main session leaves when it switches the model or the level: from
  // there on its sessions ran on what it had left.
  it("starts a created session on the model and the reasoning level of the main session", async () => {
    const other = { providerId: "zai", modelId: "glm-5" };
    const ran: Array<{ level: string | undefined; modelId: string }> = [];
    const f = await fixture(
      async (request, execution) => {
        ran.push({ level: request.options?.reasoningLevel, modelId: execution.modelId });
        return answer;
      },
      undefined,
      "unverified-history",
      "yolo",
      // A second model, for the main session to go to: the default stays glm-4.6.
      { providerRegistry: createTestProviderRegistry([other]) },
    );
    // The main session switched to another model and chose a level on it.
    await f.caller.setModel({ ...other, options: { reasoningLevel: "deep" } });
    expect(f.caller.getModel()).toBe("zai/glm-5");
    expect(f.caller.getThoughtLevel()).toBe("deep");

    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "child",
      requestId: "child-model",
    });
    await f.manager.control.waitSessions(f.ctx, {
      operations: [created.operation!],
      mode: "all",
    });
    // The root is asked for with the whole selection, it starts on it, and its turn runs on it.
    expect(f.createRootApp.mock.calls[1]![0]).toMatchObject({
      modelSelection: { ...other, options: { reasoningLevel: "deep" } },
    });
    const child = (await f.createRootApp.mock.results[1]!.value) as ZCodeApp;
    expect(child.getModelSelection!()).toEqual({ ...other, options: { reasoningLevel: "deep" } });
    expect(child.getModel()).toBe("zai/glm-5");
    expect(child.getThoughtLevel()).toBe("deep");
    expect(ran[0]).toEqual({ level: "deep", modelId: "glm-5" });

    // A model the request asks for is the one the root starts on: nothing is inherited.
    const asked = await f.manager.control.createSession(f.ctx, {
      prompt: "child with a model",
      requestId: "child-with-model",
      model: "zai/glm-4.6",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [asked.operation!], mode: "all" });
    expect(f.createRootApp.mock.calls[2]![0]).toMatchObject({ model: "zai/glm-4.6" });
    expect(f.createRootApp.mock.calls[2]![0]).not.toHaveProperty("modelSelection");

    // A main session without a selection leaves the root to the default, as before.
    f.caller.getModelSelection = () => undefined;
    await f.manager.control.createSession(f.ctx, {
      prompt: "child without a selection",
      requestId: "child-without-selection",
    });
    expect(f.createRootApp.mock.calls[3]![0]).not.toHaveProperty("modelSelection");
  });

  // Local patch (child-sessions-panel): the row of a created session, and of a fork, says who
  // made it, and the live roots of the family are found through the control object.
  it("writes the creator of a created session and of a fork to the store, and names the live roots", async () => {
    const f = await fixture(async () => answer, undefined, "unverified-history", "build");
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "child",
      requestId: "child",
    });
    await f.manager.control.waitSessions(f.ctx, {
      operations: [created.operation!],
      mode: "all",
    });
    const childId = created.session!.sessionId as SessionId;
    expect(await f.store.listSessions({ createdBy: f.caller.sessionId })).toEqual([
      expect.objectContaining({ id: childId, createdBySessionID: f.caller.sessionId }),
    ]);
    // The child created nothing.
    expect(await f.store.listSessions({ createdBy: childId })).toEqual([]);

    const messages = await f.manager.control.readSession(f.ctx, {
      session: created.session!,
      view: "messages",
    });
    if (messages.view !== "messages") throw new Error("Expected messages");
    const target = messages.messages.findLast((message) => message.role === "assistant")!;
    const fork = await f.manager.control.forkSession(f.ctx, {
      session: created.session!,
      atMessage: target.id,
      requestId: "fork",
    });
    expect(fork.status).toBe("created");
    expect(
      (await f.store.getSession(fork.session!.sessionId as SessionId))?.createdBySessionID,
    ).toBe(f.caller.sessionId);

    const live = liveSessionsOf(f.manager.control)!;
    expect(live.roots().map((root) => [root.app.sessionId, root.owned])).toEqual([
      [f.caller.sessionId, false],
      [childId, true],
      [fork.session!.sessionId, true],
    ]);
    const heard: number[] = [];
    const stop = live.subscribe(() => heard.push(1));
    const sent = await f.manager.control.sendToSession(f.ctx, {
      session: created.session!,
      prompt: "again",
      requestId: "again",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [sent.operation], mode: "all" });
    expect(heard.length).toBeGreaterThan(0);
    stop();
    // The window shows the child: a root created from now on starts in the mode of the child.
    const child = live.roots().find((root) => root.app.sessionId === childId)!.app;
    await child.setMode("yolo");
    live.focus(childId);
    await f.manager.control.createSession(f.ctx, { prompt: "grandchild", requestId: "grandchild" });
    expect(f.createRootApp.mock.calls.at(-1)![0]).toMatchObject({ mode: "yolo" });
  });

  it("uses the runtime FIFO and never completes queued input from the previous turn", async () => {
    const starts = [deferred<void>(), deferred<void>()];
    const finishes = [deferred<ModelResult>(), deferred<ModelResult>()];
    let turn = 0;
    const f = await fixture(async () => {
      const index = turn++;
      starts[index]!.resolve();
      return finishes[index]!.promise;
    });
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "one",
      requestId: "one",
    });
    await starts[0]!.promise;
    const sent = await f.manager.control.sendToSession(f.ctx, {
      session: created.session!,
      prompt: "two",
      requestId: "two",
    });
    expect(sent).toMatchObject({ admission: "accepted", delivery: "queued" });
    expect(
      await f.manager.control.sendToSession(f.ctx, {
        session: created.session!,
        prompt: "two",
        requestId: "two",
      }),
    ).toEqual(sent);
    finishes[0]!.resolve(answer);
    await starts[1]!.promise;
    const first = await f.manager.control.waitSessions(f.ctx, {
      operations: [created.operation!],
      mode: "all",
      timeoutMs: 0,
    });
    expect(first.operations[0]?.status).toBe("completed");
    expect(
      await f.manager.control.waitSessions(f.ctx, {
        operations: [sent.operation],
        mode: "all",
        timeoutMs: 0,
      }),
    ).toMatchObject({ status: "timed_out", operations: [{ status: "running" }] });
    finishes[1]!.resolve(answer);
    expect(
      await f.manager.control.waitSessions(f.ctx, { operations: [sent.operation], mode: "all" }),
    ).toMatchObject({ status: "completed", operations: [{ status: "completed" }] });
  });

  it("reads non-owned persisted history by ID but never restores or writes it", async () => {
    const f = await fixture(async () => answer);
    const external = await createRegistryBackedTestApp({
      sessionId: createSessionId(),
      sessionStore: f.store,
      skipUserConfig: true,
      env: { ZCODE_STORAGE_DIR: f.cwd },
      modelExecutor: { generateText: async () => answer },
      configuredDefaultModelSelection: { providerId: "zai", modelId: "glm-4.6" },
      runtimeConfig: { workingDirectory: f.cwd },
    });
    cleanup.push(async () => {
      await external.close?.();
    });
    await external.submitPrompt("external app or CLI owner");
    const ref = { ...f.ctx.rootSession, sessionId: external.sessionId };
    // 没有读范围的调用者只看到本进程托管的根。
    expect(
      (await f.manager.control.listSessions(f.ctx, {})).sessions.map(
        (item) => item.session.sessionId,
      ),
    ).not.toContain(external.sessionId);
    // 独立 CLI 装配声明可读本机会话库：其他进程的历史可列出、按 ID 读取正文，但只宣称可读。
    const reader = { ...f.ctx, readAnyLocalSession: true };
    const listed = (await f.manager.control.listSessions(reader, {})).sessions.find(
      (item) => item.session.sessionId === external.sessionId,
    );
    expect(listed).toMatchObject({ status: "unknown", availableActions: ["readSession"] });
    const read = await f.manager.control.readSession(reader, {
      sessionId: external.sessionId,
      view: "messages",
    });
    expect(read).toMatchObject({ view: "messages", session: { sessionId: external.sessionId } });
    expect(read.view === "messages" && read.messages.map((message) => message.text)).toContain(
      "external app or CLI owner",
    );
    for (const ctx of [f.ctx, reader])
      await expect(
        f.manager.control.sendToSession(ctx, {
          sessionId: external.sessionId,
          prompt: "do not restore",
          requestId: "external",
        }),
      ).rejects.toMatchObject({ code: "unavailable" });
    await expect(
      f.manager.control.sendToSession(reader, {
        session: ref,
        prompt: "do not restore",
        requestId: "external-ref",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    // 读取不恢复 runtime，也不为目标创建 owner。
    expect(f.createRootApp).toHaveBeenCalledTimes(1);
  });

  it("projects the active branch and hides model-only reminders when reading", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "visible question",
      requestId: "active-branch",
    });
    await f.manager.control.waitSessions(f.ctx, {
      operations: [created.operation!],
      mode: "all",
      timeoutMs: 10_000,
    });
    const sessionId = created.session!.sessionId as SessionId;
    const messages = await f.store.messages({ sessionID: sessionId });
    const user = messages.find((message) => message.info.role === "user")!;
    // 同一会话写入一条 model-only 提醒；读取方不能把它当成用户消息返回。
    const reminderId = createMessageId() as MessageId;
    await f.store.saveMessage({
      ...user.info,
      id: reminderId,
      visibility: "model-only",
      time: { created: Date.now() },
    } as never);
    await f.store.savePart({
      id: createPartId(),
      sessionID: sessionId,
      messageID: reminderId,
      type: "text",
      text: "internal reminder",
    } as never);
    const read = await f.manager.control.readSession(
      { ...f.ctx, readAnyLocalSession: true },
      { sessionId, view: "messages" },
    );
    expect(read.view === "messages" && read.messages.filter((m) => m.role === "user")).toHaveLength(1);
  });

  it("guards interrupt by execution and saves the interrupted turn before shutdown closes roots", async () => {
    const started = deferred<void>();
    const f = await fixture(async (request) => {
      started.resolve();
      return await new Promise<ModelResult>((_resolve, reject) => {
        if (request.abortSignal?.aborted) reject(request.abortSignal.reason);
        else
          request.abortSignal?.addEventListener(
            "abort",
            () => reject(request.abortSignal?.reason),
            { once: true },
          );
      });
    });
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "long work",
      requestId: "long",
    });
    await started.promise;
    expect(
      await f.manager.control.interruptSession(f.ctx, {
        session: created.session!,
        expectedExecutionId: "stale",
        requestId: "stale-stop",
      }),
    ).toMatchObject({ status: "rejected" });
    await f.manager.close();
    expect((await f.store.getSession(created.session!.sessionId as SessionId))?.lastOutcome).toBe(
      "interrupted",
    );
    expect(
      (await f.store.messages({ sessionID: created.session!.sessionId as SessionId })).length,
    ).toBeGreaterThan(0);
    await expect(
      f.manager.control.createSession(f.ctx, { prompt: "late", requestId: "late" }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
  it("renames and forks a stable completed message into an independent safe-mode root", async () => {
    const f = await fixture(async () => answer, undefined, "unverified-history", "build");
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "parent",
      requestId: "parent",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    // Local patch (upstream-stale-tests): spec 0.14 makes every receipt name its request, and
    // mutationResultSchema requires `requestId` next to the status.
    expect(
      await f.manager.control.renameSession(f.ctx, {
        session: created.session!,
        title: "Renamed",
        requestId: "rename",
      }),
    ).toEqual({ requestId: "rename", status: "applied" });
    expect((await f.store.getSession(created.session!.sessionId as SessionId))?.title).toBe(
      "Renamed",
    );
    const messages = await f.manager.control.readSession(f.ctx, {
      session: created.session!,
      view: "messages",
    });
    if (messages.view !== "messages") throw new Error("Expected messages");
    const target = messages.messages.findLast((message) => message.role === "assistant")!;
    const request = { session: created.session!, atMessage: target.id, requestId: "fork" };
    const fork = await f.manager.control.forkSession(f.ctx, request);
    expect(fork).toMatchObject({ status: "created" });
    expect(await f.manager.control.forkSession(f.ctx, request)).toEqual(fork);
    const forkApp = await f.createRootApp.mock.results.at(-1)!.value;
    expect(forkApp.getMode()).toBe("build");
    expect((await f.store.getSession(fork.session!.sessionId as SessionId))?.taskType).toBe("fork");
    const sent = await f.manager.control.sendToSession(f.ctx, {
      session: fork.session!,
      prompt: "continue fork",
      requestId: "fork-send",
    });
    expect(sent.admission).toBe("accepted");
    expect(
      await f.manager.control.waitSessions(f.ctx, { operations: [sent.operation], mode: "all" }),
    ).toMatchObject({ status: "completed", operations: [{ status: "completed" }] });
  });

  it("cancels only an observer and interrupts only the observed execution", async () => {
    const entered = deferred<void>();
    const f = await fixture(async (request) => {
      entered.resolve();
      return new Promise<ModelResult>((_resolve, reject) =>
        request.abortSignal?.addEventListener("abort", () => reject(request.abortSignal?.reason), {
          once: true,
        }),
      );
    });
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "blocked",
      requestId: "blocked",
    });
    await entered.promise;
    const cancel = new AbortController();
    const wait = f.manager.control.waitSessions(
      { ...f.ctx, signal: cancel.signal },
      { operations: [created.operation!], mode: "all" },
    );
    cancel.abort();
    expect(await wait).toMatchObject({ status: "cancelled" });
    const read = await f.manager.control.readSession(f.ctx, {
      session: created.session!,
      view: "summary",
    });
    if (read.view !== "summary") throw new Error("Expected summary");
    expect(read.summary.status).toBe("running");
    // Local patch (upstream-stale-tests): as with the rename receipt, the interrupt receipt
    // carries the identity of its request.
    expect(
      await f.manager.control.interruptSession(f.ctx, {
        session: created.session!,
        expectedExecutionId: read.summary.executionId!,
        requestId: "stop",
      }),
    ).toEqual({ requestId: "stop", status: "applied" });
    expect(
      await f.manager.control.waitSessions(f.ctx, {
        operations: [created.operation!],
        mode: "all",
      }),
    ).toMatchObject({ status: "completed", operations: [{ status: "interrupted" }] });
  });

  it("refuses writes to the borrowed actor and rejects forged path and revoked scope", async () => {
    const f = await fixture(async () => answer);
    await expect(
      f.manager.control.sendToSession(f.ctx, {
        session: f.ctx.rootSession,
        prompt: "self",
        requestId: "self-send",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    await expect(
      f.manager.control.createSession(
        { ...f.ctx, allowedScopes: [] },
        { prompt: "revoked", requestId: "revoked" },
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      f.manager.control.readSession(f.ctx, {
        session: { ...f.ctx.rootSession, workspacePath: join(f.cwd, "other") },
        view: "summary",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(f.createRootApp).toHaveBeenCalledTimes(1);
  });

  it("returns the created reference on persistence failure and never allocates a retry root", async () => {
    const f = await fixture(async () => answer);
    const factory = f.createRootApp.getMockImplementation()!;
    f.createRootApp.mockImplementationOnce(async (request) => {
      const app = await factory(request);
      vi.spyOn(app.runtime, "ensureSessionPersistedForExternalActivity").mockRejectedValueOnce(
        new Error("storage failure"),
      );
      return app;
    });
    const input = { prompt: "persist", requestId: "persist" };
    const result = await f.manager.control.createSession(f.ctx, input);
    expect(result).toMatchObject({
      creation: "created",
      firstInput: "unknown",
      delivery: "unknown",
      session: { kind: "cli" },
    });
    expect(await f.manager.control.createSession(f.ctx, input)).toEqual(result);
    expect(f.createRootApp).toHaveBeenCalledTimes(2);
  });

  it("retains existing receipts at request capacity and rejects additional roots before allocation", async () => {
    const f = await fixture(async () => answer, { requests: 2, roots: 2 });
    const input = { prompt: "bounded", requestId: "bounded" };
    const created = await f.manager.control.createSession(f.ctx, input);
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    await expect(
      f.manager.control.createSession(f.ctx, { ...input, requestId: "overflow-root" }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(await f.manager.control.createSession(f.ctx, input)).toEqual(created);
    await expect(
      f.manager.control.sendToSession(f.ctx, {
        session: created.session!,
        prompt: "overflow",
        requestId: "overflow",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(f.createRootApp).toHaveBeenCalledTimes(2);
  });

  it("preserves the committed fork reference when its runtime factory fails", async () => {
    const f = await fixture(async () => answer, undefined, "unverified-history", "build");
    const factory = f.createRootApp.getMockImplementation()!;
    f.createRootApp.mockImplementationOnce(async (request) => {
      const app = await factory(request);
      vi.spyOn(app, "sendInput");
      return app;
    });
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "fork source",
      requestId: "source",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    const parent = await f.createRootApp.mock.results[1]!.value;
    const admission = await vi.mocked(parent.sendInput).mock.results[0]!.value;
    if (admission.kind !== "started_turn") throw new Error("Expected initial turn admission");
    // TurnComplete 先于 owner 清理；等待真实执行完成，避免 fork 的 idle 检查抢先拒绝故障用例。
    await admission.completion;
    const messages = await f.store.messages({ sessionID: created.session!.sessionId as SessionId });
    expect(parent.runtime.hasActiveOrQueuedTurnWork()).toBe(false);
    const target = messages.findLast((message) => message.info.role === "assistant")!;
    f.createRootApp.mockRejectedValueOnce(new Error("runtime unavailable"));
    const input = {
      session: created.session!,
      atMessage: String(target.info.id),
      requestId: "fork-failed",
    };
    const fork = await f.manager.control.forkSession(f.ctx, input);
    expect(fork).toMatchObject({ status: "created", reason: "runtime unavailable" });
    expect(await f.store.getSession(fork.session!.sessionId as SessionId)).not.toBeNull();
    expect(await f.manager.control.forkSession(f.ctx, input)).toEqual(fork);
    await expect(
      f.manager.control.sendToSession(f.ctx, {
        session: fork.session!,
        prompt: "do not restore",
        requestId: "retry-runtime",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("closes a factory result that arrives after shutdown and preserves its request reference", async () => {
    const f = await fixture(async () => answer);
    const entered = deferred<void>();
    const release = deferred<void>();
    const factory = f.createRootApp.getMockImplementation()!;
    let closed = false;
    f.createRootApp.mockImplementationOnce(async (request) => {
      const app = await factory(request);
      const originalClose = app.close!.bind(app);
      app.close = async () => {
        await originalClose();
        closed = true;
      };
      entered.resolve();
      await release.promise;
      return app;
    });
    const creating = f.manager.control.createSession(f.ctx, {
      prompt: "late",
      requestId: "late",
    });
    await entered.promise;
    const closing = f.manager.close();
    release.resolve();
    expect(await creating).toMatchObject({
      creation: "created",
      firstInput: "unknown",
      delivery: "unknown",
    });
    await closing;
    expect(closed).toBe(true);
    expect(f.events.some((event) => event.type === "turn_started")).toBe(false);
  });

  it("atomically admits concurrent inputs in Core order without duplicate executions", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "initial",
      requestId: "initial",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    const results = await Promise.all(
      ["a", "b", "c"].map((prompt) =>
        f.manager.control.sendToSession(f.ctx, {
          session: created.session!,
          prompt,
          requestId: prompt,
        }),
      ),
    );
    expect(
      await f.manager.control.waitSessions(f.ctx, {
        operations: results.map((result) => result.operation),
        mode: "all",
      }),
    ).toMatchObject({ status: "completed" });
    const starts = f.events
      .filter((event) => event.type === "turn_started")
      .map((event) => (event.payload as { input: string }).input);
    expect(starts).toEqual(["initial", "a", "b", "c"]);
  });

  it("does not copy persisted session approvals through stable fork", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "permission source",
      requestId: "permission-source",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    const sessionId = created.session!.sessionId as SessionId;
    await f.store.updateSession({
      id: sessionId,
      permission: {
        scope: "session",
        version: 1,
        mode: "yolo",
        allow: [{ toolName: "Bash", ruleContent: "*" }],
      },
    });
    const messages = await f.store.messages({ sessionID: sessionId });
    const target = messages.findLast((message) => message.info.role === "assistant")!;
    const result = await f.manager.control.forkSession(f.ctx, {
      session: created.session!,
      atMessage: String(target.info.id),
      requestId: "no-grant-fork",
    });
    expect(result).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("permission"),
    });
    expect(f.createRootApp).toHaveBeenCalledTimes(2);
    expect(await f.store.listSessions({ directory: f.cwd })).toHaveLength(1);
  });
  it("allows a trusted fresh borrowed root to rename while retaining caller-owned shutdown", async () => {
    const f = await fixture(async () => answer, undefined, "new-independent-root");
    await f.caller.submitPrompt("fresh standalone root");
    const close = vi.spyOn(f.caller, "close");
    // Local patch (upstream-stale-tests): like the receipts above, this one names its request.
    expect(
      await f.manager.control.renameSession(f.ctx, {
        session: f.ctx.rootSession,
        title: "Fresh root",
        requestId: "rename-root",
      }),
    ).toEqual({ requestId: "rename-root", status: "applied" });
    const listed = await f.manager.control.listSessions(f.ctx, {});
    expect(listed.sessions[0]?.availableActions).toContain("renameSession");
    await f.manager.close();
    expect(close).not.toHaveBeenCalled();
    expect((await f.store.getSession(f.caller.sessionId))?.title).toBe("Fresh root");
  });

  it("closes app resources even if background cancellation fails and reports that failure", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "cleanup",
      requestId: "cleanup",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    const app = await f.createRootApp.mock.results[1]!.value;
    vi.spyOn(app.runtime, "cancelRunningRuntimeBackgroundTasks").mockRejectedValueOnce(
      new Error("background cancellation failed"),
    );
    const closed = vi.spyOn(app, "close");
    const closing = f.manager.close();
    // 测试已断言这一终态失败，清理阶段复用同一已结算 close，不重复抛测试预期错误。
    vi.spyOn(f.manager, "close").mockImplementation(() => closing.catch(() => undefined));
    await expect(closing).rejects.toThrow("CLI roots could not close cleanly");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("keeps an inconclusive first admission receipt without leaking a rejected preparation", async () => {
    const f = await fixture(async () => answer);
    const factory = f.createRootApp.getMockImplementation()!;
    f.createRootApp.mockImplementationOnce(async (request) => {
      const app = await factory(request);
      vi.spyOn(app, "sendInput").mockRejectedValueOnce(new Error("admission boundary failed"));
      return app;
    });
    const input = { prompt: "unknown admission", requestId: "unknown-admission" };
    const result = await f.manager.control.createSession(f.ctx, input);
    expect(result).toMatchObject({
      creation: "created",
      firstInput: "unknown",
      delivery: "unknown",
    });
    expect(await f.manager.control.createSession(f.ctx, input)).toEqual(result);
    expect(f.createRootApp).toHaveBeenCalledTimes(2);
    // CR-01：首发 admission 的不确定结果属于该请求，不是 root 生命周期失败。
    // 原先把任意异常写进 root.failure，会话因此永久不可写，用户再也发不出消息。
    const retried = await f.manager.control.sendToSession(f.ctx, {
      session: result.session!,
      prompt: "after an inconclusive first admission",
      requestId: "after-unknown-admission",
    });
    expect(retried).toMatchObject({ admission: "accepted" });
    // 原 requestId 仍返回同一回执，不因为后续成功而改写历史。
    expect(await f.manager.control.createSession(f.ctx, input)).toEqual(result);
    // summary 仍宣称可写动作，不退化成只读。
    const summary = await f.manager.control.readSession(f.ctx, {
      session: result.session!,
      view: "summary",
    });
    expect(summary.view === "summary" && summary.summary.availableActions).toContain(
      "sendToSession",
    );
  });

  it("rejects an App-control unsafe fork at the real owner without a child database row", async () => {
    const f = await fixture(async () => answer, undefined, "unverified-history", "build");
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "App fork source",
      requestId: "app-fork-source",
    });
    await f.manager.control.waitSessions(f.ctx, { operations: [created.operation!], mode: "all" });
    const parent = await f.createRootApp.mock.results[1]!.value;
    await f.store.updateSession({
      id: parent.sessionId,
      permission: {
        mode: "build",
        scope: "session",
        allow: [{ toolName: "Bash", ruleContent: "*" }],
      },
    });
    const messages = await f.store.messages({ sessionID: parent.sessionId });
    const boundary = messages.findLast((message) => message.info.role === "assistant")!;
    const start = messages.find((message) => message.info.role === "user")!;
    const childId = createSessionId();
    await expect(
      parent.runtime.forkStableConversationAtMessage({
        forkedSessionId: childId,
        goalBoundary: { kind: "none" },
        sourceCommandId: "app-control-real-unsafe-fork",
        target: {
          productTurnId: String(boundary.info.anchor!.turnId),
          transcriptTurnId: String(boundary.info.anchor!.turnId),
          orderedMessageIds: messages
            .slice(messages.indexOf(start), messages.indexOf(boundary) + 1)
            .map((message) => String(message.info.id)),
          boundaryMessageId: String(boundary.info.id),
        },
      }),
    ).rejects.toThrow("guard.appControlForkPermissionUnsafe");
    expect(await f.store.getSession(childId)).toBeNull();
    expect((await f.store.getSession(parent.sessionId))?.permission?.allow).toEqual([
      { toolName: "Bash", ruleContent: "*" },
    ]);
    const target = {
      productTurnId: String(boundary.info.anchor!.turnId),
      transcriptTurnId: String(boundary.info.anchor!.turnId),
      orderedMessageIds: messages
        .slice(messages.indexOf(start), messages.indexOf(boundary) + 1)
        .map((message) => String(message.info.id)),
      boundaryMessageId: String(boundary.info.id),
    };
    const ordinaryId = createSessionId();
    await parent.runtime.forkStableConversationAtMessage({
      forkedSessionId: ordinaryId,
      goalBoundary: { kind: "none" },
      sourceCommandId: "ui-real-fork",
      target,
    });
    expect((await f.store.getSession(ordinaryId))?.permission?.allow).toEqual([
      { toolName: "Bash", ruleContent: "*" },
    ]);
    await f.store.updateSession({ id: parent.sessionId, permission: { mode: "build" } });
    const safeId = createSessionId();
    await parent.runtime.forkStableConversationAtMessage({
      forkedSessionId: safeId,
      goalBoundary: { kind: "none" },
      sourceCommandId: "app-control-real-safe-fork",
      target,
    });
    expect((await f.store.getSession(safeId))?.permission).toEqual({ mode: "build" });
  });

  // Local patch (child-session-attention): a new root takes the mode of the main session of the
  // process instead of a fixed build. The setMode the old code called on the fresh root counted
  // as a change of the project default and reset it to build, so the next session of the project
  // started in build however the user had set it up.
  it("gives a new root the mode of the main session and leaves the project mode alone", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "first request",
      requestId: "inherit-mode",
    });
    expect(f.createRootApp.mock.calls[1]![0]).toMatchObject({ mode: "yolo" });
    const child = (await f.createRootApp.mock.results[1]!.value) as typeof f.caller;
    expect(child.getMode()).toBe("yolo");
    // The main session of the fixture set yolo before the child was created; that is what stays.
    expect(f.store.getProjectPermissionMode?.(projectIdFromDirectory(f.cwd))).toBe("yolo");
    await vi.waitFor(async () => {
      expect(
        (await f.manager.control.listSessions(f.ctx, {})).sessions.find(
          (session) => session.session.sessionId === created.session!.sessionId,
        ),
      ).toMatchObject({ status: "idle" });
    });
  });

  it("aligns a live root with the mode of the main session when work is sent to it", async () => {
    const f = await fixture(async () => answer);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "first request",
      requestId: "align-mode",
    });
    const child = (await f.createRootApp.mock.results[1]!.value) as typeof f.caller;
    await vi.waitFor(async () => {
      expect(
        (await f.manager.control.readSession(f.ctx, {
          session: created.session!,
          view: "summary",
        })),
      ).toMatchObject({ summary: { status: "idle" } });
    });
    await f.caller.setMode("guarded");
    await f.manager.control.sendToSession(f.ctx, {
      session: created.session!,
      prompt: "next request",
      requestId: "align-mode-send",
    });
    expect(child.getMode()).toBe("guarded");
  });

  it("wakes the creator of a session when the turn of the session ends", async () => {
    const prompts: string[] = [];
    const f = await fixture(async (request) => {
      prompts.push(userTexts(request));
      return answer;
    });
    // The creator made a turn before it created the session, as it does when the tool call
    // happens inside a turn; a session without a turn is not in the store yet.
    await runCreatorTurn(f);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "first request",
      requestId: "notify-turn-end",
    });
    // The creator runs no turn of its own: the notification starts one, as the end of a
    // background command does. A turn of the creator takes seconds, so the wait is long.
    await vi.waitFor(
      () => {
        const woken = prompts.find(
          (text) => text.includes("<session-event") && text.includes('event="turn_complete"'),
        );
        expect(woken).toBeDefined();
        expect(woken).toContain(created.session!.sessionId);
        expect(woken).toContain("A session you created has finished its turn");
      },
      { timeout: 15_000, interval: 100 },
    );
  });

  it("tells the creator when its session waits for an answer, as a question", async () => {
    const decision = deferred<PermissionBrokerResult>();
    const prompts: string[] = [];
    const question = "Which stand should the schema be checked on?";
    const f = await fixture(
      async (request) => {
        const text = userTexts(request);
        prompts.push(text);
        if (!text.includes("E2E_BACKGROUND_QUESTION")) return answer;
        if (request.messages.some((message) => message.role === "tool")) return answer;
        return toolAnswer("background-question", "AskUserQuestion", {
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
        });
      },
      undefined,
      "unverified-history",
      "yolo",
      { permissionBroker: { requestPermission: () => decision.promise } },
    );
    await runCreatorTurn(f);
    const created = await f.manager.control.createSession(f.ctx, {
      prompt: "E2E_BACKGROUND_QUESTION",
      requestId: "notify-question",
    });
    await vi.waitFor(
      () => {
        const woken = prompts.find(
          (text) => text.includes("<session-event") && text.includes('attention="question"'),
        );
        expect(woken).toBeDefined();
        expect(woken).toContain(created.session!.sessionId);
        expect(woken).toContain(question);
      },
      { timeout: 15_000, interval: 100 },
    );
    await vi.waitFor(
      async () => {
        expect(
          (await f.manager.control.listSessions(f.ctx, {})).sessions.find(
            (session) => session.session.sessionId === created.session!.sessionId,
          ),
        ).toMatchObject({
          status: "needs_attention",
          attention: { kind: "question", message: question },
        });
      },
      { timeout: 15_000, interval: 100 },
    );
    expect(
      await f.manager.control.waitSessions(f.ctx, {
        operations: [created.operation!],
        mode: "all",
        timeoutMs: 0,
      }),
    ).toMatchObject({
      status: "completed",
      operations: [{ status: "needs_attention", attention: { kind: "question", message: question } }],
    });
    decision.resolve({
      decision: "deny",
      reason: "Denied by the test",
      resolvedAt: new Date(),
    });
  });
});
