import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionId, type ModelRequest, type ModelResult } from "@zcode/contracts";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
// Local patch (child-session-model): a registry with a second model, for an app that switches.
import {
  createRegistryBackedTestApp,
  createTestProviderRegistry,
} from "../helpers/registry-backed-test-app.js";

// Local patch (child-sessions-panel): the panel of the interface reads the sessions a session
// created through its app - the live roots of the process, and the rows of the store that
// outlive it. The sessions created before the link existed are found in the transcript.

const cleanups: Array<() => Promise<void>> = [];

// Local patch (windows-workspace-tests): a process that ran in a working directory keeps it as
// its working directory until the host has finished tearing it down, and Windows then refuses
// to remove it with EBUSY. The retries are what Node offers for exactly this case.
async function removeCwd(cwd: string): Promise<void> {
  await rm(cwd, { force: true, maxRetries: 20, recursive: true, retryDelay: 50 });
}
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const answer = (text: string): ModelResult => ({
  text,
  finishReason: "stop",
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
});
const CHILD_PROMPT = "work in the background";
const CHILD_ANSWER = "background work is done";

// The first prompt tells the sessions apart: the reminders, and the notification that wakes the
// creator when its session ends a turn, are not it - and the notification carries the title of
// the session, which is its first prompt.
function isBackground(request: ModelRequest): boolean {
  const prompt = request.messages.find(
    (message) =>
      message.role === "user" && !JSON.stringify(message.content).includes("<system-reminder>"),
  );
  return JSON.stringify(prompt?.content).includes(CHILD_PROMPT);
}

async function until(read: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The condition did not come in time");
}

// Local patch (child-session-model): the fixture can run the main app the way the window of the
// CLI does - the selection of its turns held apart from the runtime - with more models than
// one, do a thing in the app before its turn that creates a session (switch the model, for
// one), and see what the session it creates ran on.
type FixtureOptions = {
  cliDefault?: boolean;
  models?: { providerId: string; modelId: string }[];
  prepare?: (root: Awaited<ReturnType<typeof createRegistryBackedTestApp>>) => Promise<void>;
  onChildRequest?: (run: { level: string | undefined; modelId: string }) => void;
};

async function fixture(options: FixtureOptions = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "zcode-child-sessions-"));
  const store = await createSqliteSessionStore({ dbPath: join(cwd, "sessions.sqlite") });
  cleanups.push(async () => {
    store.close();
    await removeCwd(cwd);
  });
  const sessionId = createSessionId("main");
  let actorCalls = 0;
  const open = (resume: boolean) =>
    createRegistryBackedTestApp({
      standaloneSessionControl: true,
      resume,
      sessionId,
      sessionStore: store,
      skipUserConfig: true,
      env: { ZCODE_STORAGE_DIR: cwd },
      configuredDefaultModelSelection: { providerId: "zai", modelId: "glm-4.6" },
      // Local patch (child-session-model): the mode of the CLI window, and the models of the test.
      ...(options.cliDefault ? { modelSelectionMode: "cli-default" as const } : {}),
      ...(options.models ? { providerRegistry: createTestProviderRegistry(options.models) } : {}),
      runtimeConfig: { workingDirectory: cwd, mode: "yolo" },
      modelExecutor: {
        generateText: async (request, execution) => {
          if (isBackground(request)) {
            options.onChildRequest?.({
              level: request.options?.reasoningLevel,
              modelId: execution.modelId,
            });
            return answer(CHILD_ANSWER);
          }
          // The creator is asked once for the session; a turn that a notification wakes is not it.
          if (!resume && actorCalls++ === 0)
            return {
              text: "",
              finishReason: "tool-calls",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              toolCalls: [
                { id: "create-child", name: "CreateSession", input: { prompt: CHILD_PROMPT } },
              ],
            };
          return answer("created");
        },
      },
    });
  const root = await open(false);
  cleanups.push(async () => {
    await root.close?.();
  });
  // Local patch (child-session-model): what the test wants done in the app before its turn.
  if (options.prepare) await options.prepare(root);
  await root.submitPrompt("Create another session");
  const childId = (await store.listSessions({ createdBy: sessionId }))[0]!.id;
  await until(async () => (await store.getSession(childId))?.lastOutcome === "completed");
  return { root, store, sessionId, childId, open };
}

describe("child sessions of an app", () => {
  it("lists the sessions a session created, live while they are in the process", async () => {
    const f = await fixture();
    expect(f.childId).not.toBe(f.sessionId);
    expect(await f.root.readChildSessions!()).toEqual({
      items: [
        expect.objectContaining({
          sessionId: f.childId,
          title: CHILD_PROMPT,
          live: true,
          state: "completed",
        }),
      ],
    });
    // A session without a creator names none.
    expect((await f.root.readChildSessions!()).creator).toBeUndefined();
    // The live app of the session is found, and nothing is found for a session that is not here.
    const child = f.root.findLiveSession!(f.childId)!;
    expect(child.sessionId).toBe(f.childId);
    expect(f.root.findLiveSession!(createSessionId("nowhere"))).toBeUndefined();
    // A live child keeps its creator in the process.
    expect(f.root.hasLiveWork!()).toBe(true);
    // The transcript of the child is read through its creator, and only through it.
    const transcript = await f.root.readChildSessionTranscript!(f.childId);
    expect(
      transcript.messages.some(
        (message) => message.role === "agent" && message.content.includes(CHILD_ANSWER),
      ),
    ).toBe(true);
    await expect(f.root.readChildSessionTranscript!(f.sessionId)).rejects.toThrow(
      "not created from the current session",
    );
    // A change in the child is told to the subscriber.
    const heard: number[] = [];
    const stop = f.root.subscribeChildSessions!(() => heard.push(1));
    const sent = await child.sendInput("and once more");
    if (sent.kind === "started_turn") await sent.completion;
    expect(heard.length).toBeGreaterThan(0);
    stop();
    // The child answers for itself: it created nothing, and its creator is live in the family -
    // the way back to it.
    expect(await child.readChildSessions!()).toEqual({
      items: [],
      creator: expect.objectContaining({ sessionId: f.sessionId, live: true }),
    });
    expect(child.findLiveSession!(f.sessionId)).toBe(f.root);
  });

  // Local patch (child-session-model): the root of the window of the CLI takes the model and the
  // level of its turns from a holder apart from its runtime, and a session it created started on
  // the default the process was started with. Once the window had switched the model or the
  // level, the session ran on what the window had left. It starts on what the window runs on.
  it("starts a session the app creates on the model and the reasoning level the app runs on", async () => {
    const other = { providerId: "zai", modelId: "glm-5" };
    const runs: Array<{ level: string | undefined; modelId: string }> = [];
    const f = await fixture({
      cliDefault: true,
      models: [other],
      onChildRequest: (run) => runs.push(run),
      // The window switched to another model and chose a level on it; the default stays glm-4.6.
      prepare: async (root) => {
        await root.setModel({ ...other, options: { reasoningLevel: "deep" } });
      },
    });
    expect(f.root.getModel()).toBe("zai/glm-5");
    expect(f.root.getThoughtLevel()).toBe("deep");
    // The session starts on the selection of the window - the model and the level - and ran on it.
    const child = f.root.findLiveSession!(f.childId)!;
    expect(child.getModelSelection!()).toEqual({ ...other, options: { reasoningLevel: "deep" } });
    expect(child.getModel()).toBe("zai/glm-5");
    expect(child.getThoughtLevel()).toBe("deep");
    expect(runs).toEqual([{ level: "deep", modelId: "glm-5" }]);
  });

  it("links the sessions created before the link existed, read from the transcript of the creator", async () => {
    const f = await fixture();
    // The row of a session created before the patch has no creator.
    await f.store.updateSession({ id: f.childId, createdBySessionID: null });
    expect(await f.store.listSessions({ createdBy: f.sessionId })).toEqual([]);
    await f.root.close?.();

    // The creator is opened again: its transcript says which session it made.
    const resumed = await f.open(true);
    cleanups.push(async () => {
      await resumed.close?.();
    });
    expect(await resumed.readChildSessions!()).toEqual({
      items: [expect.objectContaining({ sessionId: f.childId, live: false, state: "offline" })],
    });
    expect((await f.store.getSession(f.childId))?.createdBySessionID).toBe(f.sessionId);
    // The session is not in this process: there is nothing to switch to, and nothing to keep.
    expect(resumed.findLiveSession!(f.childId)).toBeUndefined();
    expect(resumed.hasLiveWork!()).toBe(false);
    const transcript = await resumed.readChildSessionTranscript!(f.childId);
    expect(transcript.messages.length).toBeGreaterThan(0);
  });
});
