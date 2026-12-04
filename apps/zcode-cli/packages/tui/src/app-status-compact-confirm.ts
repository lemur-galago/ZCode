import React from "react";
import { QUEUED_DELETE_TIMINGS, type QueuedDeleteTimings } from "./app-queued-delete.js";

// Local patch (status-compact-confirm): the compact button of the status row
// takes a confirming click, the way the delete button of a row of the queue
// panel does. The button is a caption now, not a sign of one cell, so it is
// easy to hit - and a hit is not cheap: it asks the model to summarize the
// conversation, and what the summary leaves out is gone from the context. The
// first click arms the button (its caption asks to confirm), the click that
// confirms has to come a moment later, so that a double click submits
// nothing, and an armed button goes back on its own after a while. The
// timings are the ones of the queue button, so that the two do not drift
// apart.

export type StatusCompactClick = "arm" | "wait" | "confirm";

/**
 * What a click on the compact button does at that moment: it arms a button
 * that is not armed, it changes nothing while it comes too soon after the
 * click that armed it, and inside the window it confirms.
 */
export function statusCompactClick(
  armedAt: number | undefined,
  now: number,
  timings: QueuedDeleteTimings = QUEUED_DELETE_TIMINGS,
): StatusCompactClick {
  if (armedAt === undefined) return "arm";
  const sinceArmed = now - armedAt;
  if (sinceArmed < timings.minConfirmDelayMs) return "wait";
  if (sinceArmed > timings.windowMs) return "arm";
  return "confirm";
}

/**
 * Local patch (status-compact-confirm): whether the compact button of the
 * status row is armed, for one view, and the click on it. The state lives in
 * the view and not in the row, as the confirming state of the queue panel
 * does: the row is called as a plain function by tests and embedded hosts.
 * Without the operation the click does nothing, and an armed button goes
 * back once the operation is taken away, so that a click which comes later
 * confirms nothing.
 */
export function useStatusCompactConfirm(
  onConfirm?: () => void,
  options: { now?: () => number; timings?: QueuedDeleteTimings } = {},
): { armed: boolean; click: () => void } {
  const [armedAt, setArmedAt] = React.useState<number | undefined>(undefined);
  const latest = React.useRef({
    armedAt,
    onConfirm,
    timings: options.timings ?? QUEUED_DELETE_TIMINGS,
    now: options.now ?? Date.now,
  });
  latest.current = {
    armedAt,
    onConfirm,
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
    if (onConfirm !== undefined) return;
    clearTimer();
    setArmedAt(undefined);
  }, [clearTimer, onConfirm]);

  const click = React.useCallback(() => {
    const state = latest.current;
    if (state.onConfirm === undefined) return;
    const now = state.now();
    const step = statusCompactClick(state.armedAt, now, state.timings);
    if (step === "wait") return;
    clearTimer();
    if (step === "confirm") {
      setArmedAt(undefined);
      state.onConfirm();
      return;
    }
    setArmedAt(now);
    timer.current = setTimeout(
      () => {
        timer.current = undefined;
        setArmedAt((current) => (current === now ? undefined : current));
      },
      state.timings.windowMs,
    );
  }, [clearTimer]);

  return { armed: armedAt !== undefined, click };
}
