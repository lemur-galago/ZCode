import type { TuiCopy } from "@zcode/i18n";
import type { Message, TimelineMessage } from "./app-model.js";
import type React from "react";
import { asRecord, numberField, stringField } from "./state.js";

// Local patch (compact-progress): a compaction takes a model call, and the
// row of the transcript said nothing while it ran — the opening separator
// stayed as it was until the whole thing was over. The row now keeps the
// moments the operation began and ended and the size of the context on each
// side of it: under the opening separator it counts its seconds in a caption
// of accent, and when the operation is over a second separator closes the row
// with the result.

const LOCAL_COMPACT_OPERATION_PREFIX = "local-compact";
// Local patch (compact-progress): the caption of the line under the opening
// separator, and how often a running row reads the clock; the row draws again
// only when the second changes.
export const COMPACT_PROCESSING_LABEL = "Processing...";
export const COMPACT_PROCESSING_TICK_MS = 500;
// Between the label of the result and the sizes of the context. The arrow of
// a wider font is not in the glyph set the rows rely on; the dot is the one
// the status row already draws between the model and the effort.
const COMPACT_RESULT_SEPARATOR = "·";
// A separator keeps a space on each side of its label, a cell of padding on
// each side of the row, and the least four dashes on each side.
const COMPACT_SEPARATOR_FRAME_WIDTH = 12;

let localCompactSequence = 0;

export function compactCommandFromText(text: string): string | undefined {
  const trimmed = text.trim();
  const match = /^\/(?:compact|compress)(?:\s+([\s\S]*))?$/iu.exec(trimmed);
  if (!match) return undefined;
  const instructions = match[1]?.trim();
  return instructions ? `/compact ${instructions}` : "/compact";
}

export function isCompactSlashCommand(text: string): boolean {
  return compactCommandFromText(text) !== undefined;
}

export function createLocalCompactTimelineMessage(input: {
  command?: string;
  reason?: string;
  status: TimelineMessage["status"];
}): Message {
  localCompactSequence += 1;
  const operationId = `${LOCAL_COMPACT_OPERATION_PREFIX}-${localCompactSequence}`;
  return compactTimelineMessage({
    command: input.command,
    operationId,
    reason: input.reason,
    status: input.status,
    trigger: "manual",
    type: "context_compaction",
    // Local patch (compact-progress): the click starts the clock of the row;
    // the event of the server keeps it (see upsertCompactTimelineMessage).
    ...(isRunningCompactTimelineStatus(input.status) ? { startedAt: Date.now() } : {}),
  });
}

export function compactTimelineMessageFromPayload(
  payload: Record<string, unknown>,
): Message | null {
  const operationId = stringField(payload, "operationId");
  const status = timelineStatusValue(payload.status ?? payload.timelineStatus);
  if (!operationId || !status) {
    return null;
  }
  return compactTimelineMessage({
    attempt: numberField(payload, "attempt"),
    maxAttempts: numberField(payload, "maxAttempts"),
    messageId: stringField(payload, "messageId"),
    operationId,
    reason: stringField(payload, "reason"),
    status,
    trigger: stringField(payload, "trigger"),
    type: "context_compaction",
    // Local patch (compact-progress): the size after the operation is the one
    // the context is estimated at once it is rebuilt. The count of the same
    // name is the size of the request which wrote the summary — as large as
    // the context before it — so it stands in only when there is nothing else.
    endedAt: nonNegativeField(payload, "endedAt"),
    postCompactTokenCount:
      nonNegativeField(payload, "truePostCompactTokenCount") ??
      nonNegativeField(payload, "postCompactTokenCount"),
    preCompactTokenCount: nonNegativeField(payload, "preCompactTokenCount"),
    startedAt: nonNegativeField(payload, "startedAt"),
  });
}

export function upsertCompactTimelineMessage(current: Message[], nextMessage: Message): Message[] {
  const nextTimeline = nextMessage.timeline;
  if (!nextTimeline?.operationId) {
    return current;
  }
  const existingIndex = current.findIndex((message) => {
    const timeline = message.timeline;
    if (!timeline || timeline.type !== "context_compaction") {
      return false;
    }
    return (
      (nextTimeline.messageId && timeline.messageId === nextTimeline.messageId) ||
      timeline.operationId === nextTimeline.operationId ||
      (timeline.operationId.startsWith(LOCAL_COMPACT_OPERATION_PREFIX) &&
        isRunningCompactTimelineStatus(timeline.status) &&
        !nextTimeline.operationId.startsWith(LOCAL_COMPACT_OPERATION_PREFIX))
    );
  });
  if (existingIndex < 0) {
    return [...current, nextMessage];
  }

  return current.map((message, index) => {
    if (index !== existingIndex || !message.timeline) {
      return message;
    }
    const previous = message.timeline;
    return {
      ...message,
      content: nextMessage.content || message.content,
      id: nextMessage.id ?? message.id,
      timeline: {
        ...previous,
        ...nextTimeline,
        command: nextTimeline.command ?? previous.command,
        // Local patch (compact-progress): a fact the row has learned stays:
        // the moment of the click is the earliest start, and an event which
        // lacks an end or a size takes none away.
        endedAt: nextTimeline.endedAt ?? previous.endedAt,
        postCompactTokenCount: nextTimeline.postCompactTokenCount ?? previous.postCompactTokenCount,
        preCompactTokenCount: nextTimeline.preCompactTokenCount ?? previous.preCompactTokenCount,
        startedAt: earliest(previous.startedAt, nextTimeline.startedAt),
      },
    };
  });
}

export function latestRetryableCompactCommand(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const timeline = messages[index]?.timeline;
    if (
      timeline?.type === "context_compaction" &&
      (timeline.status === "failed" || timeline.status === "interrupted")
    ) {
      return timeline.command ?? "/compact";
    }
  }
  return undefined;
}

export function failLatestStartedCompactTimeline(current: Message[], reason: string): Message[] {
  for (let index = current.length - 1; index >= 0; index -= 1) {
    const message = current[index];
    const timeline = message?.timeline;
    if (
      timeline?.type === "context_compaction" &&
      isRunningCompactTimelineStatus(timeline.status)
    ) {
      return current.map((item, itemIndex) =>
        itemIndex === index && item.timeline
          ? {
              ...item,
              timeline: {
                ...item.timeline,
                reason,
                status: "failed",
                // Local patch (compact-progress): the clock of the row stops
                // here, as it does on the event of a failure.
                endedAt: Date.now(),
              },
            }
          : item,
      );
    }
  }
  return upsertCompactTimelineMessage(
    current,
    createLocalCompactTimelineMessage({ reason, status: "failed" }),
  );
}

function compactTimelineMessage(timeline: TimelineMessage): Message {
  return {
    content: "",
    id: timeline.messageId ?? `compact-${timeline.operationId}`,
    role: "timeline",
    timeline,
  };
}

function timelineStatusValue(value: unknown): TimelineMessage["status"] | undefined {
  return value === "started" ||
    value === "retrying" ||
    value === "skipped" ||
    value === "completed" ||
    value === "failed" ||
    value === "interrupted"
    ? value
    : undefined;
}

export function isRunningCompactTimelineStatus(status: TimelineMessage["status"]): boolean {
  return status === "started" || status === "retrying";
}

// Local patch (compact-while-running): whether the last compaction of the
// transcript is still running. A compaction only runs inside a turn, and its
// row is closed by the event which ends it, so the last row says whether one
// is in flight. An earlier row which stayed open for want of its event is of
// no account once a later compaction has its row.
export function isCompactionRunning(messages: readonly Message[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const timeline = messages[index]?.timeline;
    if (timeline?.type !== "context_compaction") continue;
    return isRunningCompactTimelineStatus(timeline.status);
  }
  return false;
}

// Local patch (compact-progress): the seconds the operation has taken. A
// running row counts up to the given moment; a row which is over counts to
// its end. Nothing is counted without the moment the operation began.
export function compactElapsedSeconds(timeline: TimelineMessage, now: number): number | undefined {
  const { startedAt } = timeline;
  if (startedAt === undefined) return undefined;
  const end = isRunningCompactTimelineStatus(timeline.status) ? now : timeline.endedAt;
  if (end === undefined) return undefined;
  return Math.max(0, Math.floor((end - startedAt) / 1000));
}

export type CompactRowLine = {
  // The colors are the ones of the theme the row is drawn in: accent while
  // the operation runs, the muted text of a record which is over, warning
  // for a failure.
  color: "accent" | "muted" | "warning";
  key: "head" | "processing" | "tail";
  text: string;
};

/** The lines of the row of a compaction, ready to draw, at a count of seconds. */
export function compactRowLines(
  timeline: TimelineMessage,
  compactCopy: TuiCopy["transcript"]["compact"],
  options: { seconds: number | undefined; width: number },
): CompactRowLine[] {
  const width = Math.max(1, Math.floor(options.width));
  if (timeline.status === "skipped") {
    return [{ color: "muted", key: "head", text: compactSeparatorLine(compactCopy.skipped, width) }];
  }
  const running = isRunningCompactTimelineStatus(timeline.status);
  const color = running ? "accent" : "muted";
  const lines: CompactRowLine[] = [
    { color, key: "head", text: compactSeparatorLine(compactHeadLabel(timeline, compactCopy), width) },
  ];
  const seconds = options.seconds;
  // A row which runs without the moment it began still says that it runs.
  if (seconds !== undefined || running) {
    lines.push({
      color,
      key: "processing",
      text:
        seconds === undefined ? COMPACT_PROCESSING_LABEL : `${COMPACT_PROCESSING_LABEL} ${seconds}s`,
    });
  }
  const tail = compactTailLabel(timeline, compactCopy, width);
  if (tail !== undefined) {
    lines.push({
      color: timeline.status === "failed" ? "warning" : "muted",
      key: "tail",
      text: compactSeparatorLine(tail, width),
    });
  }
  return lines;
}

function compactSeparatorLine(label: string, width: number): string {
  const center = ` ${label} `;
  const sideWidth = Math.max(4, Math.floor((width - center.length - 6) / 2));
  const side = "-".repeat(sideWidth);
  return `${side}${center}${side}`;
}

// The opening separator keeps the label the row last ran under: an operation
// which failed on a retry is the retry it failed on.
function compactHeadLabel(
  timeline: TimelineMessage,
  compactCopy: TuiCopy["transcript"]["compact"],
): string {
  if (timeline.status === "retrying" || compactEndedInRetry(timeline)) {
    return compactCopy.retrying({
      attempt: timeline.attempt ?? 0,
      maxAttempts: timeline.maxAttempts ?? 0,
    });
  }
  return compactCopy.started;
}

function compactEndedInRetry(timeline: TimelineMessage): boolean {
  return (
    (timeline.status === "failed" || timeline.status === "interrupted") &&
    timeline.maxAttempts !== undefined &&
    (timeline.attempt ?? 0) > 1
  );
}

function compactTailLabel(
  timeline: TimelineMessage,
  compactCopy: TuiCopy["transcript"]["compact"],
  width: number,
): string | undefined {
  if (timeline.status === "completed") {
    return compactResultLabel(timeline, compactCopy.completed, width);
  }
  if (timeline.status === "failed" || timeline.status === "interrupted") {
    const label =
      timeline.status === "failed" ? compactCopy.failed : compactCopy.interrupted;
    return `${label} | ${compactCopy.retry(timeline.command ?? "/compact")}`;
  }
  return undefined;
}

// The sizes of the context go on the line only while the line keeps its
// dashes around them.
function compactResultLabel(timeline: TimelineMessage, label: string, width: number): string {
  const before = timeline.preCompactTokenCount;
  const after = timeline.postCompactTokenCount;
  if (before === undefined || after === undefined) return label;
  const withResult = `${label} ${COMPACT_RESULT_SEPARATOR} ${formatCompactTokens(before)} to ${formatCompactTokens(after)}`;
  return withResult.length + COMPACT_SEPARATOR_FRAME_WIDTH <= width ? withResult : label;
}

// The size of a context the way the status row writes it, to the whole unit.
function formatCompactTokens(value: number): string {
  const thousands = value / 1_000;
  if (thousands < 1) return String(Math.round(value));
  if (thousands < 999.5) return `${Math.round(thousands)}K`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
}

function nonNegativeField(value: Record<string, unknown>, key: string): number | undefined {
  const field = numberField(value, key);
  return field !== undefined && field >= 0 ? field : undefined;
}

function earliest(...moments: Array<number | undefined>): number | undefined {
  const known = moments.filter((moment): moment is number => moment !== undefined);
  return known.length > 0 ? Math.min(...known) : undefined;
}

export function compactErrorMessage(errorPayload: unknown): string {
  const payload = asRecord(errorPayload);
  const nestedError = asRecord(payload.error);
  return (
    stringField(nestedError, "message") ??
    stringField(payload, "message") ??
    "Context compression failed."
  );
}

export function applyCompactTimelineEvent(
  payload: Record<string, unknown>,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
): void {
  const message = compactTimelineMessageFromPayload(payload);
  if (!message) return;
  setMessages((current) => upsertCompactTimelineMessage(current, message));
}

export function applyCompactTurnErrorEvent(
  payload: Record<string, unknown>,
  setLastError: (message: string | undefined) => void,
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>,
): void {
  const message = compactErrorMessage(payload);
  setLastError(message);
  setMessages((current) => failLatestStartedCompactTimeline(current, message));
}
