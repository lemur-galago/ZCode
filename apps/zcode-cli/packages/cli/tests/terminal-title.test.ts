import assert from "node:assert/strict";
import test from "node:test";
import type { TuiOptions } from "@zcode/tui";
import type { GlobalOptions } from "@zcode/shared-types";
import type { RunDependencies } from "../src/cli-types.js";
import { createCommandCenter, type CommandCenterApp } from "../src/command-center.js";
import { runTuiCommand } from "../src/tui-command.js";
import { readTuiSessionMetadata } from "../src/tui-prompt-handler-queries.js";

// Local patch (terminal-title): the tab of a terminal shows the title a
// program sets, and the tab of the IDE is named after it. The changes of the
// title reach the TUI as events, but a session resumed from the disk reports
// none while its title event is already in its journal. So the CLI names the
// session in the places which switch to one: the startup, /new and /resume.

function app(overrides: Partial<CommandCenterApp> = {}): CommandCenterApp {
  return {
    sessionId: "sess_1a2b3c4d",
    traceId: "trace_1a2b3c4d",
    ...overrides,
  } as unknown as CommandCenterApp;
}

// A submission is asked for with the signal of its turn; the commands here start none.
const SUBMIT = { abortSignal: new AbortController().signal };

test("/new names the session it switches to: a new one has no title", async () => {
  const read: string[] = [];
  const commandCenter = createCommandCenter({
    getApp: async () => {
      throw new Error("getApp is not asked for /new");
    },
    getMode: () => "build",
    newApp: async () =>
      app({
        sessionId: "sess_new",
        getSessionTitle: async () => {
          read.push("new");
          return "";
        },
      }),
    resumeApp: async () => {
      throw new Error("resume is not asked for /new");
    },
  });

  const result = await commandCenter("/new", SUBMIT);

  assert.equal(result.response, "Started new session sess_new.");
  assert.equal(result.sessionId, "sess_new");
  // Not undefined: an absent title would leave the title of the previous session in the tab.
  assert.equal(result.sessionTitle, "");
  assert.deepEqual(read, ["new"]);
});

test("/resume names the resumed session, read once the session is resumed", async () => {
  const order: string[] = [];
  const resumedIds: Array<string | undefined> = [];
  const commandCenter = createCommandCenter({
    getApp: async () => {
      throw new Error("getApp is not asked for /resume");
    },
    getMode: () => "build",
    resumeApp: async (sessionId) => {
      resumedIds.push(sessionId);
      return app({
        sessionId: "sess_resumed",
        getSessionTitle: async () => {
          order.push("title");
          return "The title of the resumed session";
        },
        resume: async () => {
          order.push("resume");
          return {
            appliedMessageCount: 0,
            directory: "D:\\work",
            interruptedToolCount: 0,
            messageCount: 0,
            partCount: 0,
          };
        },
      });
    },
  });

  const result = await commandCenter("/resume sess_resumed", SUBMIT);

  assert.deepEqual(resumedIds, ["sess_resumed"]);
  assert.equal(result.sessionTitle, "The title of the resumed session");
  // The store is asked after the resume: the title is the one of the session at rest.
  assert.deepEqual(order, ["resume", "title"]);
});

test("an app which cannot give a title leaves the title of the tab alone", async () => {
  const commandCenter = createCommandCenter({
    getApp: async () => {
      throw new Error("getApp is not asked for /new");
    },
    getMode: () => "build",
    newApp: async () => app({ sessionId: "sess_new" }),
    resumeApp: async () =>
      app({
        sessionId: "sess_resumed",
        resume: async () => ({
          appliedMessageCount: 0,
          directory: "D:\\work",
          interruptedToolCount: 0,
          messageCount: 0,
          partCount: 0,
        }),
      }),
  });

  assert.equal((await commandCenter("/new", SUBMIT)).sessionTitle, undefined);
  assert.equal((await commandCenter("/resume sess_resumed", SUBMIT)).sessionTitle, undefined);
});

test("the metadata of the session carries its title", async () => {
  const titled = await readTuiSessionMetadata(
    app({ getSessionTitle: async () => "Title of the session" }),
  );
  assert.equal(titled.sessionTitle, "Title of the session");

  // An app without the reader has no title to give.
  const untitled = await readTuiSessionMetadata(app());
  assert.equal(untitled.sessionTitle, undefined);
});

test("the TUI starts with the title of the session it is resumed with", async () => {
  // The command closes its handler on the way out, and a closed handler gives
  // no metadata: the startup options are read while the TUI runs.
  const startupTitles: Array<string | undefined> = [];
  const depsWith = (appTitle: string | undefined) =>
    ({
      env: {},
      cwd: () => process.cwd(),
      skipUserConfig: true,
      loadDotenv: () => ({ keys: [], loaded: false, path: "" }),
      createZCodeApp: async () => ({
        close: async () => undefined,
        ...(appTitle === undefined
          ? {}
          : { getSessionTitle: async () => appTitle }),
      }),
      // With a registry the app is created; without one the read of the
      // metadata fails and the start goes on without any.
      startProcessProviderRegistryRuntime: async () => ({
        dispose() {},
        runtime: { registryService: {} },
      }),
      resolveWorkspaceGitBranch: async () => undefined,
      listCustomCommands: async () => ({ commands: [], diagnostics: [], totalDiscovered: 0 }),
      runTui: async (options: TuiOptions) => {
        startupTitles.push((await options.loadStartupOptions?.())?.initialSessionTitle);
        return 0;
      },
    }) as unknown as RunDependencies;
  const ctx = { argv: [], stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
  const options: GlobalOptions = {
    noColor: true,
    force: false,
    json: false,
    verbose: false,
    locale: "en-US",
  };

  assert.equal(
    await runTuiCommand(ctx, options, depsWith("Resumed before the first frame"), "test"),
    0,
  );
  assert.deepEqual(startupTitles, ["Resumed before the first frame"]);

  // A session without a title starts without one: the TUI names the product.
  startupTitles.length = 0;
  assert.equal(await runTuiCommand(ctx, options, depsWith(undefined), "test"), 0);
  assert.deepEqual(startupTitles, [undefined]);
});
