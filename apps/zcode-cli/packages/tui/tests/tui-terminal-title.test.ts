import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import {
  ASK_USER_QUESTION_TOOL_NAME,
  SessionEventType,
  type PermissionBrokerRequest,
  type PermissionBrokerResult,
  type SessionEvent,
  type UiThemeMode,
} from "@zcode/contracts";
import React, { act } from "react";
import { testRender } from "@mbears/opentui-react/test-utils";
import {
  TERMINAL_TITLE_FALLBACK,
  TERMINAL_TITLE_MAX_LENGTH,
  attentionCounts,
  attentionMarks,
  createTerminalTitleWriter,
  terminalTitleLabel,
  terminalTitleSequence,
  terminalTitleWithAttention,
} from "../src/app-terminal-title.js";
import { TuiApp } from "../src/app.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions, TuiRequestPermission } from "../src/types.js";

// Local patch (terminal-title): the tab of a terminal shows the title a program
// sets, and the tab of the IDE is named after it. The TUI never set one, so the
// tab kept the title of the shell however the session was named. The tab shows
// the title of the session now, and the name of the product until there is one.

const SESSION_ID = "sess_1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const CHILD_SESSION_ID = "sess_child-1a2b-3c4d-5e6f-0e1f2a3b4c5d";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the name of the product stands in for a session without a title", () => {
  assert.equal(TERMINAL_TITLE_FALLBACK, "ZCode");
  assert.equal(terminalTitleLabel(undefined), "ZCode");
  assert.equal(terminalTitleLabel(""), "ZCode");
  assert.equal(terminalTitleLabel("  \n\t "), "ZCode");
  assert.equal(terminalTitleLabel("Fix the title of the tab"), "Fix the title of the tab");
  // A title of another alphabet travels as it is.
  assert.equal(terminalTitleLabel("Заголовок вкладки"), "Заголовок вкладки");
});

test("the title is one line without control characters", () => {
  assert.equal(terminalTitleLabel("  Fix\r\nthe   tab\ttitle  "), "Fix the tab title");
  // Line separators and narrow spaces of Unicode are spaces of one cell here.
  assert.equal(terminalTitleLabel("a\u2028b\u00a0c\u2003d"), "a b c d");
  // An escape sequence inside a title must not end up in the terminal as one.
  assert.equal(terminalTitleLabel("a\u001b]0;another\u0007b\u0007c"), "a ]0;another b c");
  assert.equal(terminalTitleLabel("x\u009b[31my\u001b[0mz"), "x [31my [0mz");
  // What is left of a bare escape sequence is its text, harmless by now.
  assert.equal(terminalTitleLabel("\u001b]0;another\u0007"), "]0;another");
});

test("a long title is cut by characters, not by halves of one", () => {
  const long = "a".repeat(TERMINAL_TITLE_MAX_LENGTH + 20);
  const cut = terminalTitleLabel(long);
  assert.equal(cut.length, TERMINAL_TITLE_MAX_LENGTH);
  assert.equal(cut, `${"a".repeat(TERMINAL_TITLE_MAX_LENGTH - 1)}…`);

  // A title which fits is left alone, however many units it takes.
  const fitting = "😀".repeat(TERMINAL_TITLE_MAX_LENGTH);
  assert.equal(terminalTitleLabel(fitting), fitting);
  assert.equal(terminalTitleLabel(fitting).length, TERMINAL_TITLE_MAX_LENGTH * 2);

  const cutEmoji = terminalTitleLabel(`${fitting}b`);
  const points = Array.from(cutEmoji);
  assert.equal(points.length, TERMINAL_TITLE_MAX_LENGTH);
  assert.equal(points.at(-1), "…");
  // No unit of a pair is left alone.
  assert.ok(points.every((point) => point.length === 1 || point.codePointAt(0)! >= 0x10000));
});

test("the sequence names the window and its icon, closed with BEL", () => {
  assert.equal(terminalTitleSequence("Fix the tab"), "\u001b]0;Fix the tab\u0007");
});

test("the writer turns a title into the sequence on the stream of the renderer", () => {
  const written: string[] = [];
  const setTerminalTitle = createTerminalTitleWriter({
    write: (chunk: string) => {
      written.push(chunk);
      return true;
    },
  });

  setTerminalTitle("Fix the tab");
  setTerminalTitle(undefined);
  setTerminalTitle("  ");

  assert.deepEqual(written, [
    "\u001b]0;Fix the tab\u0007",
    "\u001b]0;ZCode\u0007",
    "\u001b]0;ZCode\u0007",
  ]);
});

test("a stream which refuses the title does not take the interface down", () => {
  const setTerminalTitle = createTerminalTitleWriter({
    write: () => {
      throw new Error("write after end");
    },
  });

  assert.doesNotThrow(() => setTerminalTitle("Fix the tab"));
});

test("the tab follows the session: its title at the start, its title events, a session a command switches to", async () => {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 24,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: 160,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  // What the tab is told, in order.
  const titles: Array<string | undefined> = [];
  const sinks = new Set<(event: SessionEvent) => void>();
  const options: TuiOptions = {
    getMainSessionId: () => SESSION_ID,
    // A session resumed before the first frame: no event will repeat its title.
    initialSessionTitle: "Resumed session",
    locale: "en-US",
    noColor: true,
    setTerminalTitle: (title) => {
      titles.push(title);
    },
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async (input) => {
      const text = typeof input === "string" ? input : input.text;
      if (text === "/new") {
        return {
          response: "New session created.",
          resetSessionProjection: true,
          sessionId: SESSION_ID,
          // The new session has no title yet.
          sessionTitle: "",
        };
      }
      return { response: "done" };
    },
    subscribeSessionEvents: (sink) => {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    workspaceDirectory: "/test/workspace",
  };
  let outcome: Promise<number> | undefined;

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    // The title the session was resumed with.
    assert.deepEqual(titles, ["Resumed session"]);

    const deliver = async (event: SessionEvent) => {
      await act(async () => {
        for (const sink of sinks) sink(event);
        await settle();
      });
    };

    // The title generated for the session.
    await deliver(titleEvent("event-1", SESSION_ID, "The title of the tab in the IDE"));
    assert.equal(titles.at(-1), "The title of the tab in the IDE");

    // A rename from outside.
    await deliver(titleEvent("event-2", SESSION_ID, "Renamed by hand"));
    assert.equal(titles.at(-1), "Renamed by hand");

    // The title of a subagent is the title of another session.
    const beforeChild = titles.length;
    await deliver(titleEvent("event-3", CHILD_SESSION_ID, "Title of a subagent"));
    assert.equal(titles.length, beforeChild);

    // /new switches to a session without a title: the tab goes back to the
    // name of the product until the first input of the new session names it.
    await act(async () => {
      await terminal.mockInput.typeText("/new");
      await settle();
      await terminal.renderOnce();
    });
    await act(async () => {
      terminal.mockInput.pressEnter();
      await settle();
    });
    for (let attempt = 0; attempt < 40 && titles.at(-1) !== ""; attempt += 1) {
      await act(async () => {
        await settle();
        await terminal.renderOnce();
      });
    }
    assert.equal(titles.at(-1), "");

    // The first input of the new session names it.
    await deliver(titleEvent("event-4", SESSION_ID, "New session titled"));
    assert.equal(titles.at(-1), "New session titled");
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

test("a session started fresh shows the name of the product from the first frame", async () => {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 24,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width: 160,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  const written: string[] = [];
  const options: TuiOptions = {
    locale: "en-US",
    noColor: true,
    // The stream stands in for the one of the renderer: the title goes out as
    // the sequence the terminal takes.
    setTerminalTitle: createTerminalTitleWriter({
      write: (chunk: string) => {
        written.push(chunk);
        return true;
      },
    }),
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => ({ response: "unused" }),
    workspaceDirectory: "/test/workspace",
  };
  let outcome: Promise<number> | undefined;

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    assert.deepEqual(written, ["\u001b]0;ZCode\u0007"]);
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

function titleEvent(id: string, sessionId: string, title: string): SessionEvent {
  return {
    id,
    payload: { previousTitle: "", source: "generated", title },
    sequenceNumber: 1,
    sessionId,
    timestamp: new Date(0),
    traceId: "trace-1",
    type: SessionEventType.SessionTitleUpdated,
  } as SessionEvent;
}

// Local patch (child-session-attention): the tab of the terminal says that the
// session waits for the user - a question, an approval - before its title, so
// that a session that waits is found among the tabs without opening each.

test("the title carries what the session waits for: questions, approvals, each with its count", () => {
  assert.deepEqual(attentionCounts([]), { approvals: 0, questions: 0 });
  assert.deepEqual(
    attentionCounts([{ questionState: {} }, {}, { questionState: {} }, {}]),
    { approvals: 2, questions: 2 },
  );
  assert.equal(attentionMarks({ approvals: 0, questions: 0 }), undefined);
  assert.equal(attentionMarks({ approvals: 1, questions: 0 }), "[!] 1");
  assert.equal(attentionMarks({ approvals: 0, questions: 1 }), "[?] 1");
  assert.equal(attentionMarks({ approvals: 2, questions: 1 }), "[?] 1 [!] 2");
  // Nothing waits: the title is the title.
  assert.equal(terminalTitleWithAttention("Stage 0", { approvals: 0, questions: 0 }), "Stage 0");
  assert.equal(terminalTitleWithAttention(undefined, { approvals: 0, questions: 0 }), undefined);
  assert.equal(
    terminalTitleWithAttention("Stage 0", { approvals: 1, questions: 1 }),
    "[?] 1 [!] 1 · Stage 0",
  );
  assert.equal(
    terminalTitleWithAttention(undefined, { approvals: 1, questions: 0 }),
    `[!] 1 · ${TERMINAL_TITLE_FALLBACK}`,
  );
  // A long title is cut by its end: the marks stay.
  const long = terminalTitleWithAttention("x".repeat(TERMINAL_TITLE_MAX_LENGTH + 20), {
    approvals: 0,
    questions: 1,
  });
  assert.ok(long?.startsWith("[?] 1 · x"));
  assert.equal(terminalTitleLabel(long).length, TERMINAL_TITLE_MAX_LENGTH);
});

test("the tab of a session that waits says so, and stops when nothing waits any more", async () => {
  const titles: Array<string | undefined> = [];
  let registered: TuiRequestPermission | undefined;
  let view: Awaited<ReturnType<typeof testRender>> | undefined;
  const options: TuiOptions = {
    getMainSessionId: () => SESSION_ID,
    initialSessionTitle: "Stage 0",
    noColor: true,
    registerPermissionRequester: (requestPermission) => {
      registered = requestPermission;
      return () => undefined;
    },
    setTerminalTitle: (title) => {
      titles.push(title);
    },
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    submitPrompt: async () => ({ response: "unused" }),
  };

  try {
    await act(async () => {
      view = await testRender(
        React.createElement(TuiApp, {
          copySelection: async () => ({ kind: "empty" as const }),
          hasCopyableSelection: () => false,
          onExit: () => undefined,
          options,
        }),
        { height: 30, kittyKeyboard: true, otherModifiersMode: true, width: 100 },
      );
      await view.renderOnce();
    });
    assert.ok(view && registered);
    assert.equal(titles.at(-1), "Stage 0");

    let approval: Promise<PermissionBrokerResult> | undefined;
    let question: Promise<PermissionBrokerResult> | undefined;
    await act(async () => {
      approval = registered!(waitingRequest("Bash", { command: "ls -la" }));
    });
    assert.equal(titles.at(-1), "[!] 1 · Stage 0");
    await act(async () => {
      question = registered!(waitingRequest(ASK_USER_QUESTION_TOOL_NAME, questionInput));
    });
    assert.equal(titles.at(-1), "[?] 1 [!] 1 · Stage 0");

    // The approval comes first: Enter confirms the Deny the panel points at.
    await act(async () => {
      await view!.mockInput!.pressEnter();
    });
    assert.equal((await approval!).decision, "deny");
    assert.equal(titles.at(-1), "[?] 1 · Stage 0");

    // The question: Enter takes the first option, Enter again submits the answers.
    await act(async () => {
      await view!.mockInput!.pressEnter();
    });
    assert.equal(titles.at(-1), "[?] 1 · Stage 0");
    await act(async () => {
      await view!.mockInput!.pressEnter();
    });
    assert.equal((await question!).decision, "modify");
    assert.equal(titles.at(-1), "Stage 0");
    assert.equal(titles.filter((title) => title?.includes("[!]")).length, 2);
  } finally {
    await act(async () => {
      view?.renderer.destroy();
    });
  }
});

const questionInput = {
  questions: [
    {
      header: "Stand",
      multiSelect: false,
      options: [
        { description: "the test stand", label: "yourpharm" },
        { description: "the other stand", label: "medway" },
      ],
      question: "Which stand?",
    },
  ],
};

function waitingRequest(toolName: string, input: unknown): PermissionBrokerRequest {
  return {
    input,
    mode: "build",
    reason: "Tool has side effects and requires approval",
    requestedAt: new Date(0),
    requestId: `permission-${toolName}`,
    riskLevel: "medium",
    ruleId: "mode.build.sideEffect",
    sessionId: SESSION_ID as PermissionBrokerRequest["sessionId"],
    toolCallId: `tool-${toolName}` as PermissionBrokerRequest["toolCallId"],
    toolName,
    traceId: "trace-1" as PermissionBrokerRequest["traceId"],
  };
}
