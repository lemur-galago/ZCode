import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { getDefaultConfigPath } from "@zcode/adapters/config";
import type { TuiOptions } from "@zcode/tui";
import type { RunDependencies } from "../src/cli-types.js";
import {
  TUI_LAYOUT_FILE_NAME,
  createTuiLayoutStore,
  parseTuiLayout,
  resolveTuiLayoutPath,
} from "../src/tui-layout-store.js";
import { runTuiCommand } from "../src/tui-command.js";

// Local patch (composer-mouse-resize): the size the composer frame was dragged
// to is kept between runs.
// Local patch (sidebar-mouse-resize): so is the width the edge of the sidebar
// was dragged to, in the same file.

test("the layout is read from a JSON object that holds numbers of rows and columns", () => {
  assert.deepEqual(parseTuiLayout('{\n  "composerRows": 14\n}\n'), { composerRows: 14 });
  assert.deepEqual(parseTuiLayout("{}"), {});
  assert.deepEqual(parseTuiLayout('{"composerRows":"nine"}'), {});
  assert.deepEqual(parseTuiLayout('{"composerRows":2.9}'), { composerRows: 2 });
  assert.deepEqual(parseTuiLayout('{"composerRows":-3}'), { composerRows: 0 });
  assert.deepEqual(parseTuiLayout('{"sidebarWidth": 70}'), { sidebarWidth: 70 });
  assert.deepEqual(parseTuiLayout('{"sidebarWidth":"wide"}'), {});
  assert.deepEqual(parseTuiLayout('{"sidebarWidth":70.9}'), { sidebarWidth: 70 });
  assert.deepEqual(parseTuiLayout('{"sidebarWidth":-3}'), { sidebarWidth: 0 });
  assert.deepEqual(parseTuiLayout('{"composerRows": 14, "sidebarWidth": 70}'), {
    composerRows: 14,
    sidebarWidth: 70,
  });
  // Whatever else the file holds is none of the layout.
  assert.deepEqual(parseTuiLayout('{"paneWidth":42}'), {});
  // A text that is no JSON object is no layout.
  assert.equal(parseTuiLayout("not json"), undefined);
  assert.equal(parseTuiLayout("[14]"), undefined);
  assert.equal(parseTuiLayout("null"), undefined);
  assert.equal(parseTuiLayout(""), undefined);
});

test("the layout lives next to the user config, in the file the embedder names, or nowhere", () => {
  assert.equal(
    resolveTuiLayoutPath({ tuiLayoutPath: "D:/elsewhere/layout.json" }),
    "D:/elsewhere/layout.json",
  );
  // A run that skips the user config leaves the files of the user alone.
  assert.equal(resolveTuiLayoutPath({ skipUserConfig: true }), undefined);
  assert.equal(
    resolveTuiLayoutPath({ skipUserConfig: false }),
    join(dirname(getDefaultConfigPath()), TUI_LAYOUT_FILE_NAME),
  );
  assert.equal(
    resolveTuiLayoutPath({ userConfigPath: "D:/cfg/config.json" }),
    join("D:/cfg", TUI_LAYOUT_FILE_NAME),
  );
  assert.equal(resolveTuiLayoutPath(), join(dirname(getDefaultConfigPath()), TUI_LAYOUT_FILE_NAME));
});

test("the store keeps the rows of a file between writes and reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zcode-tui-layout-"));
  const filePath = join(directory, "ui", TUI_LAYOUT_FILE_NAME);
  const store = createTuiLayoutStore({ filePath });

  try {
    // Nothing stored yet.
    assert.equal(await store.read(), undefined);
    // A write makes the folder of the file.
    await store.write({ composerRows: 9 });
    assert.deepEqual(await store.read(), { composerRows: 9 });
    assert.equal(await readFile(filePath, "utf8"), '{\n  "composerRows": 9\n}\n');
    // Renamed into place: nothing is left over.
    assert.deepEqual(await readdir(dirname(filePath)), [TUI_LAYOUT_FILE_NAME]);
    await store.write({ composerRows: 12 });
    assert.deepEqual(await store.read(), { composerRows: 12 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a write keeps what else the file holds and replaces a file that is no object", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zcode-tui-layout-"));
  const filePath = join(directory, TUI_LAYOUT_FILE_NAME);
  const store = createTuiLayoutStore({ filePath });

  try {
    await writeFile(filePath, '{\n  "future": true,\n  "composerRows": 3\n}\n', "utf8");
    await store.write({ composerRows: 5 });
    assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), {
      composerRows: 5,
      future: true,
    });

    // The width of the sidebar joins the size of the composer, and the other
    // way round: a write replaces what it names and nothing else.
    await store.write({ sidebarWidth: 70 });
    assert.deepEqual(await store.read(), { composerRows: 5, sidebarWidth: 70 });
    await store.write({ composerRows: 6 });
    assert.deepEqual(await store.read(), { composerRows: 6, sidebarWidth: 70 });
    assert.deepEqual(JSON.parse(await readFile(filePath, "utf8")), {
      composerRows: 6,
      sidebarWidth: 70,
      future: true,
    });

    await writeFile(filePath, "garbage", "utf8");
    assert.equal(await store.read(), undefined);
    await store.write({ composerRows: 7 });
    assert.deepEqual(await store.read(), { composerRows: 7 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a store without a file has nothing to give and nothing to keep", async () => {
  const store = createTuiLayoutStore();
  assert.equal(await store.read(), undefined);
  await store.write({ composerRows: 9 });
  assert.equal(await store.read(), undefined);
});

test("the TUI starts from the kept size and reports a new one through the store of the CLI", async () => {
  const seen: TuiOptions[] = [];
  const app = { close: async () => undefined };
  const depsWith = (extra: Record<string, unknown>) =>
    ({
      env: {},
      cwd: () => process.cwd(),
      skipUserConfig: true,
      loadDotenv: () => ({ keys: [], loaded: false, path: "" }),
      createZCodeApp: async () => app,
      startProcessProviderRegistryRuntime: async () => ({ dispose() {} }),
      resolveWorkspaceGitBranch: async () => undefined,
      listCustomCommands: async () => ({ commands: [], diagnostics: [], totalDiscovered: 0 }),
      runTui: async (options: TuiOptions) => {
        seen.push(options);
        return 0;
      },
      ...extra,
    }) as unknown as RunDependencies;
  const ctx = { argv: [], stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
  const options = { noColor: true, force: false, json: false, verbose: false, locale: "en-US" };
  const directory = await mkdtemp(join(tmpdir(), "zcode-tui-layout-"));
  const tuiLayoutPath = join(directory, TUI_LAYOUT_FILE_NAME);

  try {
    // A run that skips the user config and names no file: the size is not kept.
    assert.equal(await runTuiCommand(ctx, options, depsWith({}), "test"), 0);
    const bare = seen.at(-1);
    assert.ok(bare);
    assert.equal((await bare.loadStartupOptions?.())?.initialComposerRows, undefined);
    assert.equal((await bare.loadStartupOptions?.())?.initialSidebarWidth, undefined);
    await bare.writeLayout?.({ composerRows: 9, sidebarWidth: 70 });
    assert.deepEqual(await readdir(directory), []);

    // The file the embedder names: read at the start, written on the way.
    await writeFile(tuiLayoutPath, '{"composerRows":11,"sidebarWidth":70}', "utf8");
    assert.equal(await runTuiCommand(ctx, options, depsWith({ tuiLayoutPath }), "test"), 0);
    const filed = seen.at(-1);
    assert.ok(filed);
    const startup = await filed.loadStartupOptions?.();
    assert.equal(startup?.initialComposerRows, 11);
    assert.equal(startup?.initialSidebarWidth, 70);
    await filed.writeLayout?.({ composerRows: 6 });
    await filed.writeLayout?.({ sidebarWidth: 80 });
    assert.deepEqual(JSON.parse(await readFile(tuiLayoutPath, "utf8")), {
      composerRows: 6,
      sidebarWidth: 80,
    });

    // The store the embedder brings is the one the TUI gets.
    const writes: unknown[] = [];
    const own = {
      read: async () => ({ composerRows: 4, sidebarWidth: 60 }),
      write: async (layout: unknown) => {
        writes.push(layout);
      },
    };
    assert.equal(await runTuiCommand(ctx, options, depsWith({ tuiLayoutStore: own }), "test"), 0);
    const embedded = seen.at(-1);
    assert.ok(embedded);
    assert.equal((await embedded.loadStartupOptions?.())?.initialComposerRows, 4);
    assert.equal((await embedded.loadStartupOptions?.())?.initialSidebarWidth, 60);
    assert.equal(embedded.writeLayout, own.write);
    await embedded.writeLayout?.({ composerRows: 3 });
    await embedded.writeLayout?.({ sidebarWidth: 50 });
    assert.deepEqual(writes, [{ composerRows: 3 }, { sidebarWidth: 50 }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
