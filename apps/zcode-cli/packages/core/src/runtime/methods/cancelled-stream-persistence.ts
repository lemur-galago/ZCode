import { createPartId } from "../deps.js";
import type { MessageId, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelStreamSnapshot } from "../types.js";
import { persistTextBlockParts } from "./message-persistence.js";
import {
  commitTurnRequestEntries,
  hasAssistantReasoningContent,
} from "./turn-output-token-continuation.js";
import { recordModelHistoryRound } from "./turn-loop-state.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  buildAssistantEntries,
  createRuntimeAssistantEntry,
} from "../../agent/message-history.js";
import {
  createProviderToolRoundEntries,
  orderedAssistantHistoryBlocks,
  providerToolRoundsCompactGroupKey,
  withCompactGroupKey,
} from "../provider-tool-rounds/contract.js";

export async function persistCancelledStreamSnapshot(
  runtime: AgentRuntimeInternal,
  options: {
    assistantCreatedAt: number;
    assistantMessageId: MessageId;
    snapshot: RuntimeModelStreamSnapshot;
    traceContext: TraceContext;
  },
): Promise<void> {
  // 用户 stop 时模型请求会以异常退出，成功路径里的最终 text/reasoning
  // 持久化不会执行；这里只 flush 已经到达本进程的 text/reasoning，工具仍等终态路径处理。
  const completedAt = Date.now();
  for (const reasoning of options.snapshot.reasoning) {
    if (!hasAssistantReasoningContent(reasoning)) continue;
    await runtime.persistPart(
      {
        id: createPartId(),
        sessionID: runtime.sessionId,
        messageID: options.assistantMessageId,
        type: "reasoning",
        text: reasoning.text,
        ...(reasoning.blockIndex !== undefined ? { blockIndex: reasoning.blockIndex } : {}),
        metadata: reasoning.providerOptions,
        time: {
          start: options.assistantCreatedAt,
          end: completedAt,
        },
      },
      options.traceContext,
    );
  }
  await persistTextBlockParts(
    runtime,
    {
      messageId: options.assistantMessageId,
      textBlocks: options.snapshot.textBlocks,
      text: options.snapshot.text,
      time: { start: options.assistantCreatedAt, end: completedAt },
    },
    options.traceContext,
  );
}

/**
 * Output of a model step whose request exited through an abort: the text and
 * reasoning that reached this process are persisted first, then the same
 * entries a cold resume would rebuild are committed into the live history
 * (local tool calls never ran, so they stay out). Shared by the user Stop and
 * by the "send now" of Local patch (terminal-steer-send-now).
 * Returns the number of entries committed into the live history.
 */
export async function commitInterruptedStreamSnapshot(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: {
    assistantCreatedAt: number;
    assistantMessageId: MessageId;
    snapshot: RuntimeModelStreamSnapshot;
    traceContext: TraceContext;
  },
): Promise<number> {
  await persistCancelledStreamSnapshot(runtime, options);
  const { snapshot } = options;
  const reasoning = snapshot.reasoning.filter(hasAssistantReasoningContent);
  const modelRef = state.model
    ? { providerId: state.model.providerId, modelId: state.model.modelId }
    : undefined;
  const orderedBlocks = orderedAssistantHistoryBlocks(snapshot);
  if (orderedBlocks) {
    // The ordered snapshot shares buildAssistantEntries with a cold resume;
    // local tools stay out (a known difference, see the spec).
    const entries = buildAssistantEntries({
      blocks: orderedBlocks,
      model: modelRef,
      groupKey: providerToolRoundsCompactGroupKey(snapshot.providerToolRounds),
    });
    commitTurnRequestEntries(runtime, state.turnRequestState, entries);
    if (entries.length > 0) recordModelHistoryRound(state);
    return entries.length;
  }
  // Collapsed server-side built-in tool rounds were persisted during the
  // stream; they enter the live history here as well.
  const providerRoundEntries = createProviderToolRoundEntries(
    snapshot.providerToolRounds,
    modelRef,
    hasAssistantReasoningContent,
  );
  const hasCurrentRound = snapshot.text.length > 0 || reasoning.length > 0;
  if (hasCurrentRound || providerRoundEntries.length > 0) {
    // Without this commit the live history of this process and the provider
    // history of a cold resume would disagree.
    const entries = withCompactGroupKey(
      [
        ...providerRoundEntries,
        ...(hasCurrentRound
          ? [createRuntimeAssistantEntry(snapshot.text, undefined, reasoning, modelRef)]
          : []),
      ],
      providerToolRoundsCompactGroupKey(snapshot.providerToolRounds),
    );
    commitTurnRequestEntries(runtime, state.turnRequestState, entries);
    recordModelHistoryRound(state);
    return entries.length;
  }
  return 0;
}
