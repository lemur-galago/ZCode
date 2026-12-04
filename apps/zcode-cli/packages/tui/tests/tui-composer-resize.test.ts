import assert from "node:assert/strict";
import test from "node:test";
import type { CliRenderer, Renderable } from "@mbears/opentui-core";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import type { UiThemeMode } from "@zcode/contracts";
import React, { act } from "react";
import { createComposerFrameDrag, draggedEditorRows } from "../src/app-composer-resize.js";
import {
  InputPane,
  INPUT_MAX_EDITOR_ROWS,
  INPUT_MIN_EDITOR_ROWS,
  INPUT_PANE_MAX_HEIGHT,
  inputPaneContainerStyle,
  inputPaneDragLimits,
  inputPaneEditorRows,
  inputPaneHeight,
  inputPaneTextareaStyle,
  storedComposerRows,
} from "../src/app-input-pane.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions } from "../src/types.js";

// Rows of the frame around its editor: two borders, the status row, a blank.
const CHROME_ROWS = INPUT_PANE_MAX_HEIGHT - INPUT_MAX_EDITOR_ROWS;

type TestNode = {
  isDestroyed: boolean;
  parent?: TestNode;
  x: number;
  y: number;
  height: number;
  constructor: { name: string };
};

function findNode(renderer: CliRenderer, name: string): TestNode | undefined {
  const seen = new Set<TestNode>();
  const visit = (node: TestNode): TestNode | undefined => {
    if (seen.has(node) || node.isDestroyed) return undefined;
    seen.add(node);
    if (node.constructor.name === name) return node;
    const children = (node as unknown as { getChildren?: () => TestNode[] }).getChildren?.() ?? [];
    for (const child of children) {
      const found = visit(child);
      if (found) return found;
    }
    return undefined;
  };
  return visit((renderer as unknown as { root: TestNode }).root);
}

// The composer frame is the box that holds the textarea.
function frameGeometry(renderer: CliRenderer): { bottom: number; height: number; top: number } {
  const textarea = findNode(renderer, "TextareaRenderable");
  const frame = textarea?.parent;
  assert.ok(frame, "the composer frame is rendered");
  return { bottom: frame.y + frame.height, height: frame.height, top: frame.y };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const eightLines = "1\n2\n3\n4\n5\n6\n7\n8";
const thirtyLines = Array.from({ length: 30 }, () => "x").join("\n");

test("the field keeps the stock rows until dragged; the dragged size is its floor and the stock six its ceiling", () => {
  // Stock: the draft alone, two to six rows, whatever the terminal.
  assert.deepEqual(inputPaneDragLimits(undefined, 32), { max: 6, min: 2 });
  assert.equal(inputPaneEditorRows("", 40), INPUT_MIN_EDITOR_ROWS);
  assert.equal(inputPaneEditorRows(eightLines, 40), INPUT_MAX_EDITOR_ROWS);
  assert.equal(inputPaneEditorRows(eightLines, 40, undefined, 40), INPUT_MAX_EDITOR_ROWS);

  // A drag is limited by the terminal: it leaves 18 rows to the rest of the
  // screen, ten of them to the transcript.
  assert.deepEqual(inputPaneDragLimits(2, 32), { max: 6, min: 2 });
  assert.deepEqual(inputPaneDragLimits(9, 32), { max: 9, min: 9 });
  assert.deepEqual(inputPaneDragLimits(30, 50), { max: 30, min: 30 });
  assert.deepEqual(inputPaneDragLimits(40, 50), { max: 32, min: 32 });
  // A short terminal keeps the stock ceiling; an unknown height too.
  assert.deepEqual(inputPaneDragLimits(9, 20), { max: 6, min: 6 });
  assert.deepEqual(inputPaneDragLimits(9, undefined), { max: 6, min: 6 });

  // Below the stock six the dragged size is a floor: a draft that needs more
  // still grows the field, up to six.
  assert.equal(inputPaneEditorRows("", 40, 2, 32), 2);
  assert.equal(inputPaneEditorRows(eightLines, 40, 4, 32), 6);
  assert.equal(inputPaneEditorRows(thirtyLines, 40, 4, 32), 6);
  // Above them the field is exactly the dragged size: a longer draft scrolls inside.
  assert.equal(inputPaneEditorRows("", 40, 9, 32), 9);
  assert.equal(inputPaneEditorRows(eightLines, 40, 9, 32), 9);
  assert.equal(inputPaneEditorRows(thirtyLines, 40, 9, 32), 9);
  assert.equal(inputPaneEditorRows("", 40, 30, 32), 14);
  // A ceiling lower than the dragged size wins.
  assert.equal(inputPaneEditorRows("", 40, 9, 20), INPUT_MAX_EDITOR_ROWS);

  // The stock styles are the stock ones; the dragged ones follow the dragged size.
  const stock = inputPaneContainerStyle(true, INPUT_MAX_EDITOR_ROWS);
  assert.equal(stock.height, inputPaneHeight(INPUT_MAX_EDITOR_ROWS));
  assert.equal(stock.height, INPUT_PANE_MAX_HEIGHT);
  assert.equal(stock.maxHeight, INPUT_PANE_MAX_HEIGHT);
  assert.equal(inputPaneTextareaStyle(INPUT_MAX_EDITOR_ROWS).maxHeight, INPUT_MAX_EDITOR_ROWS);
  const dragged = inputPaneContainerStyle(true, 9, 9);
  assert.equal(dragged.height, 9 + CHROME_ROWS);
  assert.equal(dragged.maxHeight, 9 + CHROME_ROWS);
  const draggedTextarea = inputPaneTextareaStyle(9, 9);
  assert.equal(draggedTextarea.height, 9);
  assert.equal(draggedTextarea.maxHeight, 9);
  assert.equal(draggedTextarea.minHeight, INPUT_MIN_EDITOR_ROWS);
});

test("the drag of the frame top follows the pointer between the limits", () => {
  const drag = { limits: { max: 15, min: 2 }, startY: 24, startRows: 2 };
  assert.equal(draggedEditorRows(drag, 24), 2);
  assert.equal(draggedEditorRows(drag, 19), 7);
  assert.equal(draggedEditorRows(drag, 30), 2);
  assert.equal(draggedEditorRows(drag, -100), 15);
});

type FakeEvent = Parameters<ReturnType<typeof createComposerFrameDrag>["mouseDown"]>[0];

function fakeEvent(
  y: number,
  options: { button?: number; modifiers?: { alt?: boolean; ctrl?: boolean; shift?: boolean } } = {},
): { event: FakeEvent; flags: () => { prevented: boolean; stopped: boolean } } {
  const flags = { prevented: false, stopped: false };
  return {
    event: {
      button: options.button ?? 0,
      modifiers: { alt: false, ctrl: false, shift: false, ...options.modifiers },
      preventDefault: () => {
        flags.prevented = true;
      },
      stopPropagation: () => {
        flags.stopped = true;
      },
      y,
    } as unknown as FakeEvent,
    flags: () => flags,
  };
}

test("only a plain left press on the top border row starts the drag", () => {
  const captured: unknown[] = [];
  const frame = {
    ctx: { setCapturedRenderable: (renderable: unknown) => captured.push(renderable) },
    isDestroyed: false,
    y: 24,
  };
  const resized: number[] = [];
  const handlers = createComposerFrameDrag(
    () => ({ editorRows: 2, frame: frame as unknown as Renderable, limits: { max: 15, min: 2 } }),
    (rows) => resized.push(rows),
  );
  const press = (y: number, options?: Parameters<typeof fakeEvent>[1]) => {
    const probe = fakeEvent(y, options);
    handlers.mouseDown(probe.event);
    return probe.flags();
  };
  const dragTo = (y: number, options?: Parameters<typeof fakeEvent>[1]) => {
    const probe = fakeEvent(y, options);
    handlers.mouseDrag(probe.event);
    return probe.flags();
  };

  // No drag yet: a move does nothing.
  dragTo(20);
  assert.deepEqual(resized, []);

  // Rows inside the frame, other buttons and modifier presses are not the handle.
  for (const y of [25, 26, 29]) assert.deepEqual(press(y), { prevented: false, stopped: false });
  for (const options of [
    { button: 2 },
    { modifiers: { ctrl: true } },
    { modifiers: { shift: true } },
    { modifiers: { alt: true } },
  ]) {
    assert.deepEqual(press(24, options), { prevented: false, stopped: false });
  }
  for (let step = 0; step < 7; step += 1) dragTo(20);
  assert.deepEqual(resized, []);
  assert.deepEqual(captured, []);

  // The top border row: the frame takes the pointer and follows it.
  assert.deepEqual(press(24), { prevented: true, stopped: true });
  assert.deepEqual(captured, [frame]);
  assert.deepEqual(dragTo(21), { prevented: true, stopped: true });
  dragTo(30);
  dragTo(-50);
  assert.deepEqual(resized, [5, 2, 15]);

  // A release ends the drag; the pointer may still be anywhere.
  handlers.mouseUp();
  dragTo(10);
  assert.deepEqual(resized, [5, 2, 15]);

  // A drag that lost its release ends when the pointer leaves the frame ...
  press(24);
  handlers.mouseOut();
  dragTo(10);
  assert.deepEqual(resized, [5, 2, 15]);
  // ... or at the next press anywhere on the frame.
  press(24);
  press(27);
  dragTo(10);
  assert.deepEqual(resized, [5, 2, 15]);

  // Another button during the drag is not the drag.
  press(24);
  dragTo(20, { button: 1 });
  assert.deepEqual(resized, [5, 2, 15]);
  handlers.mouseUp();
});

test("a drag that moved the border reports its last size once, however it ends", () => {
  const frame = { ctx: {}, isDestroyed: false, y: 24 };
  const ended: number[] = [];
  const handlers = createComposerFrameDrag(
    () => ({ editorRows: 2, frame: frame as unknown as Renderable, limits: { max: 15, min: 2 } }),
    () => undefined,
    (rows) => ended.push(rows),
  );
  const press = (y: number) => handlers.mouseDown(fakeEvent(y).event);
  const dragTo = (y: number) => handlers.mouseDrag(fakeEvent(y).event);

  // A press on the handle without a move is no drag.
  press(24);
  handlers.mouseUp();
  assert.deepEqual(ended, []);

  // Ended by the release: the size the border stopped at.
  press(24);
  dragTo(21);
  dragTo(19);
  handlers.mouseUp();
  assert.deepEqual(ended, [7]);
  handlers.mouseOut();
  assert.deepEqual(ended, [7]);

  // Ended by the pointer leaving the frame.
  press(24);
  dragTo(28);
  handlers.mouseOut();
  assert.deepEqual(ended, [7, 2]);

  // A lost release: the next press ends the drag, once, and starts another
  // that is not a drag.
  press(24);
  dragTo(20);
  press(24);
  assert.deepEqual(ended, [7, 2, 6]);
  handlers.mouseUp();
  assert.deepEqual(ended, [7, 2, 6]);
});

test("the kept size is used when it is a number, and never below the minimum", () => {
  assert.equal(storedComposerRows(undefined), undefined);
  assert.equal(storedComposerRows(9), 9);
  assert.equal(storedComposerRows(1), INPUT_MIN_EDITOR_ROWS);
  assert.equal(storedComposerRows(Number.NaN), undefined);
  assert.equal(storedComposerRows("9" as unknown as number), undefined);
});

test("the field starts from the kept size and reports the size a drag ends with", async () => {
  const writes: unknown[] = [];
  let failWrites = false;

  function Harness(): React.ReactElement {
    return React.createElement(
      "box",
      { style: { flexDirection: "column", height: "100%", justifyContent: "flex-end" } },
      React.createElement(InputPane, {
        busy: false,
        focused: true,
        initialComposerRows: 9,
        model: "test-model",
        onInput: () => undefined,
        onSubmit: () => undefined,
        resetCursorToEndVersion: 0,
        thoughtLevel: "max",
        value: "",
        writeLayout: (layout) => {
          writes.push(layout);
          if (failWrites) return Promise.reject(new Error("disk full"));
          return undefined;
        },
      }),
    );
  }

  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(React.createElement(Harness), { height: 30, width: 60 });
    await view.renderOnce();
  });
  const current = () => frameGeometry(view?.renderer);
  const mouse = async (run: () => Promise<void>) => {
    await act(async () => {
      await run();
    });
    // React draws the update of an act once the act is over.
    await act(async () => {
      await view?.renderOnce();
    });
  };

  try {
    await mouse(async () => undefined);
    // Nine rows of the editor from the first frame on, thirteen of the frame.
    assert.deepEqual(current(), { bottom: 30, height: 13, top: 17 });
    assert.deepEqual(writes, []);

    // A click on the handle without a move keeps nothing.
    await mouse(() => view?.mockMouse.click(30, 17, 0, { delayMs: 0 }));
    assert.deepEqual(current(), { bottom: 30, height: 13, top: 17 });
    assert.deepEqual(writes, []);

    // A drag reports the size it ended with, once.
    await mouse(() => view?.mockMouse.drag(30, 17, 30, 12, 0, { delayMs: 0 }));
    assert.deepEqual(current(), { bottom: 30, height: 16, top: 14 });
    assert.deepEqual(writes, [{ composerRows: 12 }]);

    // A writer that fails is no trouble: the field still follows the pointer.
    failWrites = true;
    await mouse(() => view?.mockMouse.drag(30, 14, 30, 20, 0, { delayMs: 0 }));
    assert.deepEqual(current(), { bottom: 30, height: 10, top: 20 });
    assert.deepEqual(writes, [{ composerRows: 12 }, { composerRows: 6 }]);
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
});

test("the top border of the field is dragged in a layout", async () => {
  const height = 30;
  const width = 60;
  const contentWidth = 56;
  const longDraft = "x ".repeat(300);
  let applyDraft: ((value: string) => void) | undefined;

  function Harness(): React.ReactElement {
    const [draft, setDraft] = React.useState("");
    applyDraft = setDraft;
    return React.createElement(
      "box",
      { style: { flexDirection: "column", height: "100%", justifyContent: "flex-end" } },
      React.createElement(InputPane, {
        busy: false,
        contentWidth,
        focused: true,
        model: "test-model",
        onInput: setDraft,
        onSubmit: () => undefined,
        resetCursorToEndVersion: 0,
        thoughtLevel: "max",
        value: draft,
      }),
    );
  }

  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  await act(async () => {
    view = await testRender(React.createElement(Harness), {
      height,
      kittyKeyboard: true,
      otherModifiersMode: true,
      width,
    });
    await view.renderOnce();
  });
  // React draws the update of an act once the act is over; the layout needs a frame after it.
  const draw = async () => {
    await act(async () => {
      await view?.renderOnce();
    });
  };

  try {
    assert.ok(view);
    const current = () => frameGeometry(view?.renderer);
    const setDraft = async (value: string) => {
      await act(async () => {
        (applyDraft as ((value: string) => void) | undefined)?.(value);
      });
      await draw();
    };
    const drag = async (
      fromY: number,
      toY: number,
      fromX = 30,
      modifiers: { ctrl?: boolean } = {},
    ) => {
      await act(async () => {
        await view?.mockMouse.drag(fromX, fromY, fromX, toY, 0, { delayMs: 0, modifiers });
      });
      await draw();
    };

    await draw();
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });

    // Without a drag the field grows from the draft up to the stock six rows.
    await setDraft(longDraft);
    assert.deepEqual(current(), { bottom: 30, height: 10, top: 20 });
    await setDraft("");

    // The top border pulled up by five rows: the field grows and its bottom
    // stays put. The pointer leaves the frame at the first move of the drag.
    await drag(24, 19);
    assert.deepEqual(current(), { bottom: 30, height: 11, top: 19 });

    // A short draft leaves the field at the dragged size, and a long one
    // does not grow it past that: above the stock six the field is what was
    // dragged.
    await setDraft("one");
    assert.deepEqual(current(), { bottom: 30, height: 11, top: 19 });
    await setDraft(longDraft);
    assert.deepEqual(current(), { bottom: 30, height: 11, top: 19 });
    await setDraft("");

    // Up to the ceiling of the terminal: 30 - 18 = 12 rows of the editor.
    await drag(19, 0);
    assert.deepEqual(current(), {
      bottom: 30,
      height: 12 + CHROME_ROWS,
      top: 30 - 12 - CHROME_ROWS,
    });

    // And down to the stock minimum.
    await drag(30 - 12 - CHROME_ROWS, 29);
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });

    // With a long draft at the stock six the border follows a pull up ...
    await setDraft(longDraft);
    assert.deepEqual(current(), { bottom: 30, height: 10, top: 20 });
    await drag(20, 18);
    assert.deepEqual(current(), { bottom: 30, height: 12, top: 18 });
    // ... and a pull down goes back to the six and stops there: a draft
    // that needs six rows keeps them.
    await drag(18, 28);
    assert.deepEqual(current(), { bottom: 30, height: 10, top: 20 });
    await setDraft("");
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });

    // A press inside the field is not the handle.
    await drag(26, 10);
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });
    // Nor is the top border with Ctrl held.
    await drag(24, 14, 30, { ctrl: true });
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });
    // Nor the side border below the top row.
    await drag(26, 14, 0);
    assert.deepEqual(current(), { bottom: 30, height: 6, top: 24 });
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
});

test("the top border of the composer is dragged in the running TUI", async () => {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 32,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: 110,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  const options: TuiOptions = {
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => ({ response: "ok" }),
    workspaceDirectory: "/test/workspace",
    writeClipboardText: async () => undefined,
  };
  let outcome: Promise<number> | undefined;

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    const frame = () => frameGeometry(terminal.renderer);
    const transcriptHeight = () => findNode(terminal.renderer, "ScrollBoxRenderable")?.height;
    const drag = async (fromY: number, toY: number) => {
      await act(async () => {
        await terminal.mockMouse.drag(40, fromY, 40, toY, 0, { delayMs: 0 });
      });
      // React draws the update of an act once the act is over.
      await act(async () => {
        await terminal.renderOnce();
      });
    };

    assert.deepEqual(frame(), { bottom: 30, height: 6, top: 24 });
    assert.equal(transcriptHeight(), 22);

    // The top border pulled up by five rows: the transcript gave them.
    await drag(24, 19);
    assert.deepEqual(frame(), { bottom: 30, height: 11, top: 19 });
    assert.equal(transcriptHeight(), 17);

    // Up to the ceiling of a 32-row terminal: 14 rows of the editor, ten of the transcript.
    await drag(19, 0);
    assert.deepEqual(frame(), { bottom: 30, height: 18, top: 12 });
    assert.equal(transcriptHeight(), 10);

    // And down to the stock minimum.
    await drag(12, 29);
    assert.deepEqual(frame(), { bottom: 30, height: 6, top: 24 });
    assert.equal(transcriptHeight(), 22);

    // Back up to the ceiling, where a long draft leaves the dragged field
    // at its size and scrolls inside it.
    await drag(24, 0);
    assert.deepEqual(frame(), { bottom: 30, height: 18, top: 12 });
    await act(async () => {
      await terminal.mockInput.pasteBracketedText("x ".repeat(800));
    });
    await act(async () => {
      await settle();
      await terminal.renderOnce();
    });
    assert.deepEqual(frame(), { bottom: 30, height: 18, top: 12 });
    const rows = terminal.captureCharFrame().split("\n");
    assert.ok(rows[12].includes("╭"), rows[12]);
    assert.ok(rows[13].includes("x x"), rows[13]);
    assert.ok(rows[29].includes("╰"), rows[29]);
    assert.ok(rows[30].includes("CMPCT"), rows[30]);

    // Pulled down, the border follows to the stock six, where the long
    // draft keeps it.
    await drag(12, 29);
    assert.deepEqual(frame(), { bottom: 30, height: 10, top: 20 });
    assert.equal(transcriptHeight(), 18);
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

test("the running TUI starts from the kept size and reports a new one", async () => {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 32,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: 110,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  const writes: unknown[] = [];
  const options: TuiOptions = {
    initialComposerRows: 9,
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => ({ response: "ok" }),
    workspaceDirectory: "/test/workspace",
    writeClipboardText: async () => undefined,
    writeLayout: (layout) => {
      writes.push(layout);
    },
  };
  let outcome: Promise<number> | undefined;

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    const frame = () => frameGeometry(terminal.renderer);
    const transcriptHeight = () => findNode(terminal.renderer, "ScrollBoxRenderable")?.height;

    // The first frame has the kept size: no flash of the stock field.
    assert.deepEqual(frame(), { bottom: 30, height: 13, top: 17 });
    assert.equal(transcriptHeight(), 15);
    assert.deepEqual(writes, []);

    // Up to the ceiling of the terminal, and reported.
    await act(async () => {
      await terminal.mockMouse.drag(40, 17, 40, 0, 0, { delayMs: 0 });
    });
    await act(async () => {
      await terminal.renderOnce();
    });
    assert.deepEqual(frame(), { bottom: 30, height: 18, top: 12 });
    assert.deepEqual(writes, [{ composerRows: 14 }]);
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});
