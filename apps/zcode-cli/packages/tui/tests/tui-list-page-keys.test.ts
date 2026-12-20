import assert from "node:assert/strict";
import test from "node:test";
import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import type { UiThemeMode } from "@zcode/contracts";
import { act } from "react";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
type Modifiers = { ctrl?: boolean };
type Point = { x: number; y: number };
type ScrollBox = Pick<ScrollBoxRenderable, "scrollHeight" | "scrollTop" | "viewport">;

// The sidebar shows itself from 121 columns on: the terminal is wide enough for it.
const WIDTH = 160;
const HEIGHT = 40;
// The list of the sidebar is a terminal less 22 rows: eighteen here.
const LIST_ROWS = HEIGHT - 22;
const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
const HOME = "\x1b[H";
const END = "\x1b[F";
const LONG_ANSWER = Array.from(
  { length: 80 },
  (_, index) => `line-${String(index + 1).padStart(2, "0")}`,
).join("\n");

// Local patch (list-page-keys): PgUp/PgDn and Ctrl+Home/Ctrl+End scrolled the transcript only.
// The lists of the sidebar - the subagents, the sessions the session created - took the wheel
// and the thumb, but not the keys: over a list that did not fit its rows the keys turned the
// transcript behind it. Now the list under the pointer takes them, as it takes the wheel; with
// the pointer elsewhere, or over a list that fits its rows, they stay with the transcript.
// The keys go through the real handler of the application, with the pointer brought by the
// mouse of the test renderer.

test("without a mouse the page keys scroll the transcript; a list of the sidebar stays", async () => {
  const app = await startApp({ response: LONG_ANSWER, subagents: 12 });
  try {
    await app.submit("hello");
    assert.ok(await app.waitFor("line-70"), "the long answer is on screen");
    const transcript = app.transcript();
    const list = app.list();
    assert.ok(list.scrollHeight > list.viewport.height, "the list does not fit its rows");
    const before = transcript.scrollTop;
    assert.ok(before > 0, "the transcript has rows above the window");
    await app.key(PAGE_UP);
    assert.ok(transcript.scrollTop < before, "the transcript went up a page");
    assert.equal(list.scrollTop, 0);
  } finally {
    await app.close();
  }
});

test("the page keys over a list that does not fit turn the list and not the transcript", async () => {
  const app = await startApp({ response: LONG_ANSWER, subagents: 12 });
  try {
    await app.submit("hello");
    assert.ok(await app.waitFor("line-70"), "the long answer is on screen");
    const point = await app.waitFor("Worker 1");
    assert.ok(point, "the list is on screen");
    await app.moveTo(point.x, point.y);

    const list = app.list();
    const transcript = app.transcript();
    const transcriptBefore = transcript.scrollTop;
    assert.equal(list.viewport.height, LIST_ROWS);
    const last = list.scrollHeight - list.viewport.height;
    assert.ok(last > 0, "the list has rows outside its window");

    // A page down and back.
    await app.key(PAGE_DOWN);
    assert.equal(list.scrollTop, last, "one page reaches the end of the list");
    await app.key(PAGE_UP);
    assert.equal(list.scrollTop, 0);
    // The start and the end, as the transcript takes them.
    await app.key(END, { ctrl: true });
    assert.equal(list.scrollTop, last);
    await app.key(HOME, { ctrl: true });
    assert.equal(list.scrollTop, 0);
    // The transcript behind the list did not move.
    assert.equal(transcript.scrollTop, transcriptBefore);
  } finally {
    await app.close();
  }
});

test("the pointer over the transcript: the page keys scroll it, though the list was under it before", async () => {
  const app = await startApp({ response: LONG_ANSWER, subagents: 12 });
  try {
    await app.submit("hello");
    const listPoint = await app.waitFor("Worker 1");
    assert.ok(listPoint, "the list is on screen");
    await app.moveTo(listPoint.x, listPoint.y);
    const text = await app.waitFor("line-70");
    assert.ok(text, "the long answer is on screen");
    await app.moveTo(text.x, text.y);

    const transcript = app.transcript();
    const list = app.list();
    const before = transcript.scrollTop;
    assert.ok(before > 0, "the transcript has rows above the window");
    await app.key(PAGE_UP);
    assert.ok(transcript.scrollTop < before, "the transcript went up a page");
    assert.equal(list.scrollTop, 0, "the list stays");
  } finally {
    await app.close();
  }
});

test("over a list that fits its rows the page keys stay with the transcript", async () => {
  const app = await startApp({ response: LONG_ANSWER, subagents: 2 });
  try {
    await app.submit("hello");
    const point = await app.waitFor("Worker 1");
    assert.ok(point, "the list is on screen");
    await app.moveTo(point.x, point.y);

    const transcript = app.transcript();
    const list = app.list();
    assert.ok(list.scrollHeight <= list.viewport.height, "the list fits its rows");
    const before = transcript.scrollTop;
    assert.ok(before > 0, "the transcript has rows above the window");
    await app.key(PAGE_UP);
    assert.ok(transcript.scrollTop < before, "the transcript went up a page");
    assert.equal(list.scrollTop, 0);
  } finally {
    await app.close();
  }
});

test("a letter typed with the pointer over the list goes to the composer", async () => {
  const app = await startApp({ subagents: 12 });
  try {
    const point = await app.waitFor("Worker 1");
    assert.ok(point, "the list is on screen");
    await app.moveTo(point.x, point.y);
    // The letter is the "down" of a question panel: here it is a letter of the draft.
    await app.key("j");
    await app.key("\r");
    assert.deepEqual(app.submitted, ["j"]);
  } finally {
    await app.close();
  }
});

function directoryOf(count: number) {
  const running = Array.from({ length: count }, (_, index) => ({
    childSessionId: `child-${index}`,
    status: "running" as const,
    subagentType: "general",
    title: `Worker ${index + 1}`,
  }));
  return {
    childSessionIds: running.map((item) => item.childSessionId),
    ended: { items: [], total: 0 },
    revision: 1,
    running,
  };
}

async function startApp(options: { response?: string; subagents: number }): Promise<{
  close: () => Promise<void>;
  key: (sequence: string, modifiers?: Modifiers) => Promise<void>;
  list: () => ScrollBox;
  moveTo: (x: number, y: number) => Promise<void>;
  submit: (text: string) => Promise<void>;
  submitted: string[];
  transcript: () => ScrollBox;
  waitFor: (text: string) => Promise<Point | undefined>;
}> {
  const environment = globalThis as typeof globalThis & ActEnvironment;
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: HEIGHT,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: WIDTH,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  const submitted: string[] = [];
  const tuiOptions: TuiOptions = {
    locale: "en-US",
    noColor: true,
    readSubagents: async () => directoryOf(options.subagents),
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async (input) => {
      submitted.push(typeof input === "string" ? input : input.text);
      return { response: options.response ?? "ok" };
    },
    workspaceDirectory: "/test/workspace",
  };
  let outcome: Promise<number> | undefined;
  await act(async () => {
    outcome = runTuiWithRenderer(tuiOptions, terminal.renderer);
    await terminal.renderOnce();
  });
  // The renderer renders asked frames on the next tick or after a timer: every look at the
  // screen waits for it to come to rest first.
  const rest = async (): Promise<void> => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const state = terminal.renderer.getSchedulerState();
      if (!state.isRunning && !state.isRendering && !state.hasScheduledRender) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    assert.fail("the renderer did not come to rest");
  };
  const perform = async (action: () => unknown | Promise<unknown>): Promise<void> => {
    await act(async () => {
      await rest();
      await action();
      await rest();
      await terminal.renderOnce();
    });
  };
  const scrollBox = (id: string): ScrollBox => {
    const box = terminal.renderer.root.findDescendantById(id) as ScrollBoxRenderable | undefined;
    assert.ok(box, `the scroll box ${id}`);
    return box;
  };
  // Where a text is on screen: its row, and a column inside it.
  const pointOf = (text: string): Point | undefined => {
    const lines = terminal.captureCharFrame().split("\n");
    const y = lines.findIndex((line) => line.includes(text));
    return y === -1 ? undefined : { x: lines[y].indexOf(text) + 1, y };
  };
  return {
    close: async () => {
      await act(async () => {
        resolveThemeMode("dark");
        terminal.renderer.destroy();
      });
      await outcome;
      environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    },
    key: (sequence, modifiers) => perform(() => terminal.mockInput.pressKey(sequence, modifiers)),
    list: () => scrollBox("subagent-directory"),
    moveTo: (x, y) => perform(() => terminal.mockMouse.moveTo(x, y)),
    submit: async (text) => {
      await act(async () => {
        terminal.mockInput.typeText(text);
        await settle();
        terminal.mockInput.pressEnter();
        await rest();
      });
      await perform(() => undefined);
    },
    submitted,
    transcript: () => scrollBox("main-transcript"),
    waitFor: async (text) => {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const point = pointOf(text);
        if (point) return point;
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
          await terminal.renderOnce();
        });
      }
      return undefined;
    },
  };
}
