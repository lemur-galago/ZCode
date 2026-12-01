import { createPartId, TurnMachineImpl } from "../deps.js";
import type { MessageId, TraceContext } from "../deps.js";
import { committedToolSearchDelivery } from "./turn-output-token-continuation.js";
import { emptyTokenUsageInfo } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelStreamSnapshot } from "../types.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { drainInlineGuideForNextRequest } from "./turn-guide-drain.js";
import { commitInterruptedStreamSnapshot } from "./cancelled-stream-persistence.js";
import type { createStreamingToolCoordinator } from "./streaming-tool-coordinator.js";

// Local patch (terminal-steer-send-now): "send now" for a queued input.
//
// The turn has one abort scope for the whole turn: when it fires, the turn is
// over and the next request carries an interrupt marker. Delivering a waiting
// input right now needs something narrower: the step in flight (the model
// request, or the tool batch that followed it) is cut short, the input is
// drained into the history, and the SAME turn continues with another request.
// Each model step therefore arms a scope of its own; the turn scope feeds into
// it, so a real Stop still reaches the request and the tools.

/** Reason carried by the step scope when "send now" cuts a step short. */
export const STEP_INTERRUPT_REASON = "steer_send_now";

/** The finish reason persisted on a model step that "send now" cut short. */
export const STEP_INTERRUPTED_FINISH = "steer_interrupted";

export interface ArmedStepInterrupt {
  controller: AbortController;
  /** Detaches the scope: the turn listener, the signal of the state and the handle on the turn. */
  release: () => void;
}

export function armStepInterrupt(state: RegularTurnLoopState): ArmedStepInterrupt {
  const controller = new AbortController();
  const abortWithTurn = (): void => {
    controller.abort(state.turnAbortSignal.reason);
  };
  if (state.turnAbortSignal.aborted) abortWithTurn();
  else state.turnAbortSignal.addEventListener("abort", abortWithTurn, { once: true });
  state.stepAbortSignal = controller.signal;
  const activeTurn = state.activeTurn;
  if (activeTurn) activeTurn.stepInterrupt = controller;
  return {
    controller,
    release: () => {
      state.turnAbortSignal.removeEventListener("abort", abortWithTurn);
      state.stepAbortSignal = undefined;
      if (activeTurn && activeTurn.stepInterrupt === controller) {
        activeTurn.stepInterrupt = undefined;
      }
    },
  };
}

/** The signal a model request or a tool batch of the current step must listen to. */
export function stepAbortSignalOf(state: RegularTurnLoopState): AbortSignal {
  return state.stepAbortSignal ?? state.turnAbortSignal;
}

/** True while the step scope is aborted and the turn itself is not. */
export function isStepInterrupted(state: RegularTurnLoopState): boolean {
  return state.stepAbortSignal?.aborted === true && !state.turnAbortSignal.aborted;
}

/**
 * The model request of the step was cut by "send now". What reached this
 * process is kept as a normal completed step (no interrupt marker, no error on
 * the message), the waiting input goes into the history, and the caller
 * continues the loop with another request.
 */
export async function settleStepInterruptedModelStep(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: {
    assistantCreatedAt: number;
    assistantMessageId: MessageId;
    modelTraceContext: TraceContext;
    snapshot: RuntimeModelStreamSnapshot;
    streamingToolCoordinator: ReturnType<typeof createStreamingToolCoordinator>;
  },
): Promise<void> {
  const model = state.model;
  if (!model) {
    throw new Error("Model-backed turn step finish requires the loop Model");
  }
  // Read-only tools that started during the stream are stopped; their cards
  // get a terminal state from the ledger events of abandon().
  await options.streamingToolCoordinator.abandon("cancelled");
  await commitInterruptedStreamSnapshot(runtime, state, {
    assistantCreatedAt: options.assistantCreatedAt,
    assistantMessageId: options.assistantMessageId,
    snapshot: options.snapshot,
    traceContext: options.modelTraceContext,
  });
  // The usage of a request that did not finish is unknown; the step is closed
  // with empty tokens, as a step that was replaced is.
  await runtime.persistPart(
    {
      id: createPartId(),
      sessionID: runtime.sessionId,
      messageID: options.assistantMessageId,
      type: "step-finish",
      reason: STEP_INTERRUPTED_FINISH,
      cost: 0,
      tokens: emptyTokenUsageInfo(),
    },
    options.modelTraceContext,
  );
  await runtime.persistAssistantMessage(
    options.assistantMessageId,
    state.currentUserMessageId,
    options.assistantCreatedAt,
    {
      toolSearchDelivery: committedToolSearchDelivery(state.turnRequestState),
      completed: Date.now(),
      finish: STEP_INTERRUPTED_FINISH,
    },
    options.modelTraceContext,
    model,
  );
  state.modelResponse = options.snapshot.text;
  state.modelStepCount += 1;
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.receiveModelResponse(state.modelResponse),
  );
  // The stream of this assistant message ended without a finish part: tell the
  // clients, so that a streaming bubble closes before the input row appears.
  await runtime.emitModelStreamingEvent(
    {
      assistantMessageId: options.assistantMessageId,
      delta: "",
      done: true,
      kind: "finish",
    },
    options.modelTraceContext,
    state.events,
  );
  if (await drainInlineGuideForNextRequest(runtime, state)) {
    state.normalInputPreparationPending = "text_guide";
  }
  state.turnMachine = new TurnMachineImpl(state.turnMachine.aggregateResults());
  runtime.logger?.info("Model step interrupted to deliver a queued input", {
    event: "turn.step.interrupted_for_steer",
    module: "core.runtime",
    status: "completed",
    stepInterruptedBy: STEP_INTERRUPT_REASON,
  });
}
