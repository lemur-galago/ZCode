// Local patch (compact-while-running): a second /compact while a compaction
// runs used to go to the runtime as an input of a busy turn. The turn of a
// compaction takes no input into itself, so the runtime put the command into
// its deferred queue: the row "/compact" hung in the panel of the queue for
// the rest of the compaction, and when it was over the text came back into
// the composer - the terminal client has no one to take a command out of
// that queue. Nothing was compacted twice, and the row was there for a
// minute and a half for nothing. Now the command is refused on the spot
// while a compaction runs: nothing goes to the runtime, the text stays in
// the composer, and the status row says why. The compact button of the
// status row goes dim for that time and takes no click.
import assert from "node:assert/strict";
import test from "node:test";
import { createTestRenderer } from "@mbears/opentui-core/testing";
import { testRender } from "@mbears/opentui-react/test-utils";
import { SessionEventType, type SessionEvent, type TurnId, type UiThemeMode } from "@zcode/contracts";
import { getZCodeCopy } from "@zcode/i18n";
import React, { act } from "react";
import {
  createLocalCompactTimelineMessage,
  isCompactionRunning,
} from "../src/app-compact-timeline.js";
import {
  inputActiveStatusRow,
  STATUS_COMPACT_CONFIRM_LABEL,
  STATUS_COMPACT_LABEL,
} from "../src/app-input-status.js";
import { palette, type DraftAttachment, type Message, type TimelineMessage } from "../src/app-model.js";
import { useSubmitValue } from "../src/app-submit-controller.js";
import { runTuiWithRenderer } from "../src/tui.js";
import type { TuiOptions, TuiPromptInput } from "../src/types.js";

const COPY = getZCodeCopy("en-US").tui;
// The status the refusal leaves in the row.
const RUNNING = "Context compression is already running.";
const BADGE = "45.2K / 1M (5%)";
const STATUS_OPTIONS = {
  contextUsage: { contextUsed: 45_231, contextWindow: 1_000_000 },
  model: "zai-api/GLM-5.3",
  thoughtLevel: "high",
};
const ROW_WITHOUT_BUTTON = ["GLM-5.3", " · ", "high", "  ", BADGE, " "];

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type ActEnvironment = { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = globalThis as typeof globalThis & ActEnvironment;
type View = Awaited<ReturnType<typeof testRender>>;

// ---------------------------------------------------------------------------
// The fact: whether a compaction runs.
// ---------------------------------------------------------------------------

const compaction = (status: TimelineMessage["status"], operationId = "cmp-1"): Message => ({
  content: "",
  role: "timeline",
  timeline: { operationId, status, type: "context_compaction" },
});
const user = (text: string): Message => ({ content: text, role: "user" });

test("a compaction runs while the last row of one is started or retrying", () => {
  assert.equal(isCompactionRunning([]), false);
  assert.equal(isCompactionRunning([user("hello"), { content: "hi", role: "agent" }]), false);
  for (const status of ["started", "retrying"] as const) {
    assert.equal(isCompactionRunning([compaction(status)]), true, status);
  }
  // The row of the click, before any event of the server: a local operation.
  assert.equal(
    isCompactionRunning([createLocalCompactTimelineMessage({ status: "started" })]),
    true,
  );
});

test("the row of a compaction which is over does not count, whatever follows it", () => {
  for (const status of ["completed", "skipped", "failed", "interrupted"] as const) {
    assert.equal(
      isCompactionRunning([compaction(status), user("and now?"), { content: "sure", role: "agent" }]),
      false,
      status,
    );
  }
  // A compaction inside a turn: the messages of the turn come after its row,
  // and it runs all the same.
  assert.equal(
    isCompactionRunning([compaction("started", "cmp-auto"), user("a follow-up")]),
    true,
  );
});

test("an earlier row which stayed open is of no account once a later compaction has its row", () => {
  // The event which was to close the first never came; the second ran and
  // closed.
  assert.equal(
    isCompactionRunning([compaction("started", "cmp-stuck"), compaction("completed", "cmp-next")]),
    false,
  );
  assert.equal(
    isCompactionRunning([compaction("completed", "cmp-old"), compaction("retrying", "cmp-next")]),
    true,
  );
});

// ---------------------------------------------------------------------------
// The status row: the button while a compaction runs.
// ---------------------------------------------------------------------------

test("the refusal has its own line in the status row, and it is in both catalogs", () => {
  assert.equal(COPY.status.compactRunning, RUNNING);
  assert.equal(getZCodeCopy("zh-CN").tui.status.compactRunning.length > 0, true);
  // It is not mistaken for the line of a compaction which runs or is over.
  assert.notEqual(COPY.status.compactRunning, COPY.status.compacting);
  assert.notEqual(COPY.status.compactRunning, COPY.status.compacted);
});

type TextNode = {
  onMouseDown?: (event: { preventDefault: () => void; stopPropagation: () => void }) => void;
  style?: unknown;
  text: string;
};

function collectTextNodes(node: unknown): TextNode[] {
  if (Array.isArray(node)) return node.flatMap(collectTextNodes);
  if (typeof node !== "object" || node === null || !("props" in node)) return [];

  const element = node as {
    props?: { children?: unknown; onMouseDown?: TextNode["onMouseDown"]; style?: unknown };
    type?: unknown;
  };
  const children = element.props?.children;
  const current =
    element.type === "text" && typeof children === "string"
      ? [{ onMouseDown: element.props?.onMouseDown, style: element.props?.style, text: children }]
      : [];
  return [...current, ...collectTextNodes(children)];
}

const rowNodes = (options: Parameters<typeof inputActiveStatusRow>[2]) =>
  collectTextNodes(inputActiveStatusRow(COPY, undefined, options));

// The button closes the row: its caption is the last segment, after the same
// segments as before.
const buttonOf = (nodes: TextNode[]): TextNode | undefined => {
  assert.deepEqual(nodes.map((node) => node.text), [...ROW_WITHOUT_BUTTON, STATUS_COMPACT_LABEL]);
  return nodes.at(-1);
};

const noClick = { preventDefault: () => undefined, stopPropagation: () => undefined };
/** A click on a node of the row, the way the terminal hands it over. */
const press = (node: TextNode | undefined) => {
  node?.onMouseDown?.(noClick);
};

test("while a compaction runs the compact button is dim and takes no click", () => {
  let clicks = 0;
  const button = buttonOf(
    rowNodes({
      ...STATUS_OPTIONS,
      contentWidth: 120,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
      statusCompactUnavailable: true,
    }),
  );

  // The button keeps its cells, so the row does not move while the compaction
  // runs; its color is the one of the segments which are no target.
  assert.deepEqual(button?.style, { fg: palette.muted, flexShrink: 0 });
  assert.notEqual(palette.muted, palette.accent);
  assert.equal(button?.onMouseDown, undefined);
  press(button);
  assert.equal(clicks, 0);
});

test("a button which is not available does not show the confirming caption", () => {
  // Armed right before the compaction began: the caption of the confirmation
  // would ask for a click which can only be refused.
  const button = buttonOf(
    rowNodes({
      ...STATUS_OPTIONS,
      contentWidth: 120,
      onStatusCompactMouseDown: () => undefined,
      statusCompactArmed: true,
      statusCompactUnavailable: true,
    }),
  );

  assert.notEqual(button?.text, STATUS_COMPACT_CONFIRM_LABEL);
  assert.deepEqual(button?.style, { fg: palette.muted, flexShrink: 0 });
  assert.equal(button?.onMouseDown, undefined);
});

test("once the compaction is over the button is a target in accent again", () => {
  let clicks = 0;
  const button = buttonOf(
    rowNodes({
      ...STATUS_OPTIONS,
      contentWidth: 120,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
      statusCompactUnavailable: false,
    }),
  );

  assert.deepEqual(button?.style, { fg: palette.accent, flexShrink: 0 });
  press(button);
  assert.equal(clicks, 1);
});

test("in a rendered row the cells of the dim caption take no click", async () => {
  const width = 60;
  let clicks = 0;
  const view = await testRender(
    inputActiveStatusRow(COPY, undefined, {
      ...STATUS_OPTIONS,
      contentWidth: width,
      onStatusCompactMouseDown: () => {
        clicks += 1;
      },
      statusCompactUnavailable: true,
    }),
    { height: 1, width },
  );

  try {
    await act(async () => {
      await view.renderOnce();
    });
    const row = view.captureCharFrame().split("\n")[0] ?? "";
    // The caption is where it always is: the last cells of the row, one cell
    // after the badge.
    assert.ok(row.endsWith(`${BADGE} ${STATUS_COMPACT_LABEL}`), JSON.stringify(row));
    assert.equal(row.length, width);
    for (let column = width - STATUS_COMPACT_LABEL.length; column < width; column += 1) {
      await act(async () => {
        await view.mockMouse.click(column, 0);
      });
    }
    assert.equal(clicks, 0);
  } finally {
    await act(async () => {
      view.renderer.destroy();
    });
  }
});

// ---------------------------------------------------------------------------
// The submit of the app around its hook.
// ---------------------------------------------------------------------------

type TurnState = { busy: boolean; compactionRunning: boolean };
type HostApi = {
  draft: () => string;
  setAttachments: (attachments: DraftAttachment[]) => void;
  setState: (state: TurnState) => void;
  submit: (text: string) => Promise<void>;
  type: (text: string) => void;
};

// The submit of the app around its hook: the draft of the composer, the
// attachments of the draft, and the two ways to the runtime.
function SubmitHost({
  api,
  initial,
  onStatus,
  options,
}: {
  api: React.MutableRefObject<HostApi | null>;
  initial: TurnState;
  onStatus: (status: string) => void;
  options: TuiOptions;
}) {
  const [busy, applyBusy] = React.useState(() => initial.busy);
  const [compactionRunning, applyCompactionRunning] = React.useState(
    () => initial.compactionRunning,
  );
  const [draft, setDraftValue] = React.useState("");
  const draftRef = React.useRef("");
  draftRef.current = draft;
  const draftAttachmentsRef = React.useRef<DraftAttachment[]>([]);
  const turnRef = React.useRef<AbortController | undefined>(undefined);
  const submitValue = useSubmitValue({
    activeTurnId: busy ? ("turn-1" as TurnId) : undefined,
    applyResult: () => undefined,
    applySessionEvent: () => undefined,
    busy,
    compactRunningStatus: COPY.status.compactRunning,
    compactionRunning,
    draftAttachmentsRef,
    emptyPromptStatus: COPY.input.typePrompt,
    messageInsertIndex: 0,
    options,
    resolveSubmittedText: (value) => value,
    setBusy: () => undefined,
    setDraftAttachments: () => undefined,
    setDraftValue,
    setLastError: () => undefined,
    setLiveModelText: () => undefined,
    setMessages: () => undefined,
    setQueuedInputs: () => undefined,
    setSelection: () => undefined,
    setSlashSelection: () => undefined,
    setStatus: onStatus,
    setStatusDetails: () => undefined,
    turnRef,
  });
  // A function handed to a setter is an update, as one handed to useState is
  // lazy: the state goes in a closure of its own.
  const type = React.useRef<(text: string) => void>(() => undefined);
  type.current = setDraftValue;
  React.useImperativeHandle(
    api,
    () => ({
      draft: () => draftRef.current,
      setAttachments: (attachments) => {
        draftAttachmentsRef.current = attachments;
      },
      setState: (state) => {
        applyBusy(() => state.busy);
        applyCompactionRunning(() => state.compactionRunning);
      },
      submit: (text) => submitValue(text),
      type: (text) => type.current(text),
    }),
    [submitValue],
  );
  return React.createElement("text", null, "probe");
}

const promptText = (input: TuiPromptInput): string => (typeof input === "string" ? input : input.text);

async function mountSubmitHost(initial: TurnState) {
  const sent: TuiPromptInput[] = [];
  const started: TuiPromptInput[] = [];
  const statuses: string[] = [];
  const options: TuiOptions = {
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    sendInput: async (input) => {
      sent.push(input);
      // What the runtime answers to an input while the turn of a compaction
      // runs: it is queued, and nothing takes a command out of that queue.
      return {
        kind: "queued",
        pendingInputId: "pending-1",
        queueLength: sent.length,
        turnId: "turn-1" as TurnId,
      };
    },
    submitPrompt: async (input) => {
      started.push(input);
      return { response: "" };
    },
  };
  const api = React.createRef<HostApi>();
  const view = await testRender(
    React.createElement(SubmitHost, {
      api,
      initial,
      onStatus: (status) => statuses.push(status),
      options,
    }),
    { height: 3, width: 40 },
  );
  await act(async () => {
    await view.renderOnce();
  });
  return { api, sent, started, statuses, view };
}

/** What the user did: typed the text, then pressed Enter. */
const enter = async (api: React.MutableRefObject<HostApi | null>, text: string) => {
  await act(async () => {
    api.current?.type(text);
    await settle();
  });
  await act(async () => {
    await api.current?.submit(text);
  });
};

/** Each test gets the environment of act for its host, and gives it back. */
async function withHost(
  initial: TurnState,
  run: (host: Awaited<ReturnType<typeof mountSubmitHost>>) => Promise<void>,
) {
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const host = await mountSubmitHost(initial);
  try {
    await run(host);
  } finally {
    await act(async () => {
      host.view.renderer.destroy();
    });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
}

test("while a compaction runs, /compact typed in the turn is refused on the spot", async () => {
  await withHost({ busy: true, compactionRunning: true }, async (host) => {
    for (const command of ["/compact", "/compress", "/compact keep the failures", "  /compact  "]) {
      await enter(host.api, command);

      // Nothing reached the runtime, by either way: no row "/compact" hangs
      // in the panel of the queue until the compaction is over.
      assert.deepEqual(host.sent, [], command);
      assert.deepEqual(host.started, [], command);
      // The text stays in the composer: the user sends it once the
      // compaction is over, or edits it.
      assert.equal(host.api.current?.draft(), command);
    }
    assert.deepEqual(host.statuses, [RUNNING, RUNNING, RUNNING, RUNNING]);
  });
});

test("the refusal is for the command alone: an ordinary message goes to the turn as before", async () => {
  await withHost({ busy: true, compactionRunning: true }, async (host) => {
    await enter(host.api, "and what about the tests?");
    assert.deepEqual(host.sent, ["and what about the tests?"]);
    assert.deepEqual(host.statuses, ["Queueing input...", "Input queued."]);
    assert.equal(host.api.current?.draft(), "");

    // A text which only starts like the command is a message as well.
    await enter(host.api, "/compactness is a virtue");
    assert.deepEqual(host.sent, ["and what about the tests?", "/compactness is a virtue"]);
    assert.deepEqual(host.statuses, [
      "Queueing input...",
      "Input queued.",
      "Queueing input...",
      "Input queued (2 pending).",
    ]);
  });
});

test("with attachments the text is a message, not the command", async () => {
  await withHost({ busy: true, compactionRunning: true }, async (host) => {
    const attachment: DraftAttachment = {
      id: 1,
      path: "src/a.ts",
      placeholder: "[file 1]",
      type: "file",
    };
    await act(async () => {
      host.api.current?.setAttachments([attachment]);
    });
    await enter(host.api, "/compact [file 1]");
    assert.deepEqual(host.sent, [
      { attachments: [{ path: "src/a.ts", type: "file" }], text: "/compact [file 1]" },
    ]);
    assert.deepEqual(host.statuses, ["Queueing input...", "Input queued."]);
  });
});

test("once the compaction is over the command goes to the turn as before", async () => {
  await withHost({ busy: true, compactionRunning: true }, async (host) => {
    await enter(host.api, "/compact");
    assert.deepEqual(host.sent, []);

    // The event of the end of the compaction came; the turn goes on.
    await act(async () => {
      host.api.current?.setState({ busy: true, compactionRunning: false });
      await settle();
    });
    await enter(host.api, "/compact");
    assert.deepEqual(host.sent, ["/compact"]);
    assert.deepEqual(host.statuses, [RUNNING, "Queueing input...", "Input queued."]);
  });
});

test("a row which stayed running holds back an idle composer for nothing", async () => {
  // No turn is running, so no compaction can be running either, whatever the
  // last row of a compaction says: the command starts a turn.
  await withHost({ busy: false, compactionRunning: true }, async (host) => {
    await enter(host.api, "/compact");
    assert.deepEqual(host.sent, []);
    assert.deepEqual(host.started, ["/compact"]);
    assert.deepEqual(host.statuses, ["Thinking..."]);
  });
});

// ---------------------------------------------------------------------------
// The whole TUI.
// ---------------------------------------------------------------------------

test("in the whole TUI a second /compact during a compaction is refused, and the button takes no click", async () => {
  const width = 140;
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  const terminal = await createTestRenderer({
    exitOnCtrlC: false,
    height: 24,
    screenMode: "alternate-screen",
    targetFps: 30,
    useThread: false,
    width,
  });
  let resolveThemeMode!: (mode: UiThemeMode) => void;
  terminal.renderer.waitForThemeMode = () =>
    new Promise<UiThemeMode>((resolve) => {
      resolveThemeMode = resolve;
    });
  let finishCompaction!: () => void;
  let finishTurn!: () => void;
  const compactionRun = new Promise<void>((resolve) => {
    finishCompaction = resolve;
  });
  const turn = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  const sent: string[] = [];
  const submitted: string[] = [];
  let compactions = 0;
  const options: TuiOptions = {
    locale: "en-US",
    noColor: true,
    stderr: process.stderr,
    stdin: process.stdin,
    stdout: process.stdout,
    sendInput: async (input) => {
      sent.push(promptText(input));
      return { kind: "queued", pendingInputId: "pending-1", queueLength: 1, turnId: "turn-1" as TurnId };
    },
    submitPrompt: async (input, submitOptions) => {
      const text = promptText(input);
      submitted.push(text);
      if (text === "/compact") {
        compactions += 1;
        if (compactions > 1) {
          // The context has just been compacted: there is nothing to do.
          await submitOptions.onEvent?.(
            sessionEvent(SessionEventType.CompactCompleted, {
              messageId: "msg-compact-2",
              operationId: "cmp-2",
              status: "skipped",
              trigger: "manual",
            }),
          );
          return { response: "Context is up to date; no compression needed" };
        }
        // The first response of the session brings the context badge; then
        // the compaction begins and takes its time.
        await submitOptions.onEvent?.(
          sessionEvent(SessionEventType.ModelSelected, {
            contextWindow: 1_000_000,
            modelSelection: { modelId: "GLM-5.4", options: { reasoningLevel: "max" }, providerId: "zai-api" },
          }),
        );
        await submitOptions.onEvent?.(
          sessionEvent(SessionEventType.ModelComplete, {
            usage: { inputTokens: 165_000, outputTokens: 1_200, totalTokens: 166_200 },
          }),
        );
        await submitOptions.onEvent?.(
          sessionEvent(SessionEventType.CompactStarted, {
            messageId: "msg-compact-1",
            operationId: "cmp-1",
            preCompactTokenCount: 399_270,
            startedAt: Date.now(),
            status: "started",
            trigger: "manual",
          }),
        );
        await compactionRun;
        await submitOptions.onEvent?.(
          sessionEvent(SessionEventType.CompactCompleted, {
            endedAt: Date.now(),
            messageId: "msg-compact-1",
            operationId: "cmp-1",
            postCompactTokenCount: 389_088,
            preCompactTokenCount: 399_270,
            status: "completed",
            trigger: "manual",
            truePostCompactTokenCount: 18_418,
          }),
        );
        return { response: "Compacted" };
      }
      await turn;
      return { response: "done" };
    },
    workspaceDirectory: "/test/workspace",
  };
  let outcome: Promise<number> | undefined;
  const frameRows = async () => {
    await act(async () => {
      await terminal.renderOnce();
    });
    return terminal.captureCharFrame().split("\n");
  };
  const waitFor = async (what: string, predicate: (line: string) => boolean): Promise<string[]> => {
    let rows = await frameRows();
    for (let attempt = 0; attempt < 40 && !rows.some(predicate); attempt += 1) {
      await act(async () => {
        await sleep(50);
        await terminal.renderOnce();
      });
      rows = terminal.captureCharFrame().split("\n");
    }
    assert.ok(rows.some(predicate), `${what}: ${JSON.stringify(rows)}`);
    return rows;
  };
  const type = async (text: string) => {
    await act(async () => {
      await terminal.mockInput.typeText(text);
      await settle();
      await terminal.renderOnce();
    });
  };
  const pressEnter = async () => {
    await act(async () => {
      await terminal.mockInput.pressEnter();
      await settle();
      await terminal.renderOnce();
    });
  };
  // The row of the status: the one with the context badge.
  const statusRow = (rows: string[]) => {
    const row = rows.find((line) => line.includes("165K / 1M"));
    assert.ok(row, JSON.stringify(rows));
    return row;
  };
  // The rows which say "/compact": the field of the composer while the text
  // is there, and a row of the panel of the queue if the command was queued.
  const rowsWithCommand = (rows: string[]) => rows.filter((line) => line.includes("/compact"));

  await act(async () => {
    outcome = runTuiWithRenderer(options, terminal.renderer);
    await terminal.renderOnce();
  });

  try {
    // The first /compact: the compaction runs, and takes its time.
    await type("/compact");
    await pressEnter();
    let rows = await waitFor("the compaction runs", (line) => line.includes("Compressing context"));
    let status = statusRow(rows);
    assert.ok(
      status.includes(`165K / 1M (17%) ${STATUS_COMPACT_LABEL}`),
      JSON.stringify(rows),
    );

    // The caption takes clicks, and none of them arms the button.
    const buttonColumn = status.indexOf(STATUS_COMPACT_LABEL);
    for (let column = buttonColumn; column < buttonColumn + STATUS_COMPACT_LABEL.length; column += 1) {
      await act(async () => {
        await terminal.mockMouse.click(column, rows.indexOf(status));
        await settle();
      });
    }
    rows = await frameRows();
    assert.ok(!statusRow(rows).includes(STATUS_COMPACT_CONFIRM_LABEL), JSON.stringify(rows));
    assert.deepEqual(sent, []);

    // The command typed while the compaction runs: nothing reaches the
    // runtime, so no row of the queue appears; the text stays in the field,
    // and the status row says why.
    await type("/compact");
    await pressEnter();
    rows = await waitFor("the status says a compaction runs", (line) => line.includes(RUNNING));
    assert.deepEqual(sent, []);
    assert.deepEqual(submitted, ["/compact"]);
    assert.equal(rowsWithCommand(rows).length, 1, JSON.stringify(rowsWithCommand(rows)));

    // The compaction is over. The text is still in the field: Enter sends
    // it now, and it goes through.
    await act(async () => {
      finishCompaction();
      await settle();
    });
    rows = await waitFor("the compaction is over", (line) => line.includes("Context compressed"));
    assert.equal(rowsWithCommand(rows).length, 1, JSON.stringify(rowsWithCommand(rows)));
    await pressEnter();
    rows = await waitFor("the second compaction was skipped", (line) =>
      line.includes("Context is up to date"),
    );
    assert.deepEqual(submitted, ["/compact", "/compact"]);
    assert.deepEqual(sent, []);
    assert.equal(rowsWithCommand(rows).length, 0, JSON.stringify(rowsWithCommand(rows)));

    // No compaction runs: in an ordinary turn the command goes to the
    // runtime as before.
    await type("hello");
    await pressEnter();
    await type("/compact");
    await pressEnter();
    rows = await waitFor("the command was queued", (line) => line.includes("Input queued"));
    assert.deepEqual(submitted, ["/compact", "/compact", "hello"]);
    assert.deepEqual(sent, ["/compact"]);

    await act(async () => {
      finishTurn();
      await settle();
    });
  } finally {
    await act(async () => {
      resolveThemeMode("dark");
      terminal.renderer.destroy();
    });
    await outcome;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

let sequenceNumber = 0;

function sessionEvent(type: SessionEventType, payload: unknown): SessionEvent {
  sequenceNumber += 1;
  return {
    id: `event-${sequenceNumber}`,
    payload,
    sequenceNumber,
    sessionId: "session-1",
    timestamp: new Date(0),
    traceId: "trace-1",
    type,
  } as SessionEvent;
}
