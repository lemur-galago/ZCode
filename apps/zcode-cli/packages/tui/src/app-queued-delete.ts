import React from "react";
import type { QueuedInput } from "./app-model.js";

// Local patch (terminal-queue-delete): the delete button of a row of the queue
// panel removes nothing with its first click. That click arms the button - its
// label turns from Delete into a block that asks to confirm - and the next
// click on it, the one that confirms, removes the queued input of the row. Two
// clicks are asked on purpose: the button sits next to Send now, and a click
// meant for one must not cost a typed message. As with Send now there is no
// key for it, so no key can trigger it by accident.

/**
 * The least time between the click that arms the button and the click that
 * confirms it. The two clicks of a double click come closer than this, so a
 * double click arms the button and leaves it armed.
 */
export const QUEUED_DELETE_MIN_CONFIRM_DELAY_MS = 600;

/**
 * How long the button stays armed. Past it the label is Delete again, and the
 * next click starts over.
 */
export const QUEUED_DELETE_CONFIRM_WINDOW_MS = 5_000;

export type QueuedDeleteTimings = {
  readonly minConfirmDelayMs: number;
  readonly windowMs: number;
};

export const QUEUED_DELETE_TIMINGS: QueuedDeleteTimings = {
  minConfirmDelayMs: QUEUED_DELETE_MIN_CONFIRM_DELAY_MS,
  windowMs: QUEUED_DELETE_CONFIRM_WINDOW_MS,
};

/** The armed button of one queued input, and the moment it was armed. */
export type QueuedDeleteConfirm = {
  readonly id: string;
  readonly armedAt: number;
};

export type QueuedDeleteClick = "arm" | "wait" | "remove";

/**
 * What a click on the delete button of the queued input does at that moment:
 * it arms a button that is not armed for that input, it changes nothing while
 * it comes too soon after the click that armed it, and inside the window it
 * confirms the removal.
 */
export function queuedDeleteClick(
  confirm: QueuedDeleteConfirm | undefined,
  pendingInputId: string,
  now: number,
  timings: QueuedDeleteTimings = QUEUED_DELETE_TIMINGS,
): QueuedDeleteClick {
  if (confirm === undefined || confirm.id !== pendingInputId) return "arm";
  const sinceArmed = now - confirm.armedAt;
  if (sinceArmed < timings.minConfirmDelayMs) return "wait";
  if (sinceArmed > timings.windowMs) return "arm";
  return "remove";
}

/**
 * Local patch (terminal-queue-delete): whether the delete button of a queued
 * input is armed, for one view, and the click on it. The state lives in the
 * view and not in the panel, as the fold of the list does (see
 * useQueuedInputFold): the panel is called as a plain function by tests and
 * embedded hosts. One button is armed at a time, and the armed state belongs
 * to one input: once that input leaves the queue - delivered, sent now, its
 * turn over - there is nothing left to confirm, and a click on any other
 * button starts over. Without the operation the click does nothing.
 */
export function useQueuedInputDelete(
  inputs: readonly QueuedInput[],
  remove?: (pendingInputId: string) => void,
  options: { now?: () => number; timings?: QueuedDeleteTimings } = {},
): { armedId: string | undefined; click: (pendingInputId: string) => void } {
  const [confirm, setConfirm] = React.useState<QueuedDeleteConfirm | undefined>(undefined);
  const latest = React.useRef({
    confirm,
    remove,
    timings: options.timings ?? QUEUED_DELETE_TIMINGS,
    now: options.now ?? Date.now,
  });
  latest.current = {
    confirm,
    remove,
    timings: options.timings ?? QUEUED_DELETE_TIMINGS,
    now: options.now ?? Date.now,
  };
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimer = React.useCallback(() => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  React.useEffect(() => clearTimer, [clearTimer]);

  React.useEffect(() => {
    const armed = latest.current.confirm;
    if (armed === undefined || inputs.some((input) => input.id === armed.id)) return;
    clearTimer();
    setConfirm(undefined);
  }, [clearTimer, inputs]);

  const click = React.useCallback(
    (pendingInputId: string) => {
      const state = latest.current;
      if (state.remove === undefined) return;
      const now = state.now();
      const step = queuedDeleteClick(state.confirm, pendingInputId, now, state.timings);
      if (step === "wait") return;
      clearTimer();
      if (step === "remove") {
        setConfirm(undefined);
        state.remove(pendingInputId);
        return;
      }
      const armed: QueuedDeleteConfirm = { id: pendingInputId, armedAt: now };
      setConfirm(armed);
      timer.current = setTimeout(
        () => {
          timer.current = undefined;
          setConfirm((current) =>
            current?.id === armed.id && current.armedAt === armed.armedAt ? undefined : current,
          );
        },
        state.timings.windowMs,
      );
    },
    [clearTimer],
  );

  return { armedId: confirm?.id, click };
}
