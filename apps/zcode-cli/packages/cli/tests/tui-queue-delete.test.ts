import assert from "node:assert/strict";
import test from "node:test";
import type { TuiOptions, TuiRemoveQueuedResult } from "@zcode/tui";
import type { RunDependencies } from "../src/cli-types.js";
import { runTuiCommand } from "../src/tui-command.js";

// Local patch (terminal-queue-delete): the delete button of a row of the queue
// panel reaches the runtime through the prompt handler of the CLI. The
// operation the TUI gets asks the app to remove that queued input, and an
// input that is not waiting any more - or an app that knows nothing of queue
// items - is refused and nothing changes.

type QueueApp = {
  close?: () => Promise<void>;
  removeQueueItem?: (pendingInputId: string) => Promise<boolean>;
};

// What the operation the TUI got answers for each input. It is asked while the
// TUI runs: the prompt handler is closed once the TUI is over.
async function removeThrough(app: QueueApp, pendingInputIds: string[]): Promise<TuiRemoveQueuedResult[]> {
  const outcome: TuiRemoveQueuedResult[] = [];
  const deps = {
    env: {},
    cwd: () => process.cwd(),
    skipUserConfig: true,
    loadDotenv: () => ({ keys: [], loaded: false, path: "" }),
    createZCodeApp: async () => app,
    // The first ask creates the app, and an app is made with the registry.
    startProcessProviderRegistryRuntime: async () => ({
      runtime: { registryService: {} },
      dispose() {},
    }),
    resolveWorkspaceGitBranch: async () => undefined,
    listCustomCommands: async () => ({ commands: [], diagnostics: [], totalDiscovered: 0 }),
    runTui: async (options: TuiOptions) => {
      const removeQueued = options.removeQueued;
      assert.ok(removeQueued, "the TUI gets the operation");
      for (const pendingInputId of pendingInputIds) {
        outcome.push(await removeQueued(pendingInputId));
      }
      return 0;
    },
  } as unknown as RunDependencies;
  const ctx = { argv: [], stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
  const options = { noColor: true, force: false, json: false, verbose: false, locale: "en-US" };
  assert.equal(await runTuiCommand(ctx, options, deps, "test"), 0);
  return outcome;
}

test("the operation asks the app to remove that queued input, and reports a refusal as one", async () => {
  const asked: string[] = [];
  // The runtime removed the first; not the second: that input is gone, or it
  // is being delivered.
  const answers: Record<string, boolean> = { "pending-1": true };
  const outcome = await removeThrough(
    {
      close: async () => undefined,
      removeQueueItem: async (pendingInputId) => {
        asked.push(pendingInputId);
        return answers[pendingInputId] ?? false;
      },
    },
    ["pending-1", "pending-2"],
  );
  assert.deepEqual(asked, ["pending-1", "pending-2"]);
  assert.deepEqual(outcome, [{ kind: "removed" }, { kind: "rejected", reason: "not_queued" }]);
});

test("an app without queue items of its own refuses, and nothing is thrown", async () => {
  assert.deepEqual(await removeThrough({ close: async () => undefined }, ["pending-1"]), [
    { kind: "rejected", reason: "not_queued" },
  ]);
});
