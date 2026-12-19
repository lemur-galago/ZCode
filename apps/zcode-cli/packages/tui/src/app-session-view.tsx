// Local patch (child-sessions-panel): the transcript of a session the current session created,
// read-only - the way the transcript of a subagent is shown - with the way to the session
// itself: the window switches to it, and comes back through its own panel.

import React from "react";
import type { TuiCopy } from "@zcode/i18n";
import { ContentPane } from "./app-transcript-components.js";
import { palette } from "./app-model.js";
import { SESSIONS_COPY, type ChildSessionsController } from "./app-session-children.js";
import { truncateDisplay } from "./app-terminal-width.js";

const h = React.createElement;
type ClickEvent = { stopPropagation(): void };

export function SessionView({
  controller,
  copy,
  contentWidth,
  pendingMain,
  onSwitch,
}: {
  controller: ChildSessionsController;
  copy: TuiCopy;
  contentWidth: number;
  pendingMain: boolean;
  /** The window switches to the session shown, as /resume of it does. */
  onSwitch(): void;
}): React.ReactElement {
  const labels = SESSIONS_COPY;
  // The state follows the list; the selection is the copy taken when the session was opened.
  const selected = controller.selected!;
  const current =
    controller.items.find((item) => item.sessionId === selected.sessionId) ?? selected;
  const transcript = controller.transcript;
  const messages = transcript?.liveModelText
    ? [
        ...transcript.messages,
        { role: "agent" as const, content: transcript.liveModelText, streaming: true },
      ]
    : (transcript?.messages ?? []);
  const stopped =
    (action: () => void) =>
    (event: ClickEvent): void => {
      event.stopPropagation();
      action();
    };
  return h(
    "box",
    { id: "session-view", style: { flexDirection: "column", flexGrow: 1, minHeight: 0 } },
    h(
      "text",
      {
        id: "session-back",
        selectable: false,
        onMouseUp: stopped(controller.back),
        style: { fg: palette.accent, height: 1, flexShrink: 0 },
      },
      labels.back,
    ),
    h(
      "text",
      { style: { fg: palette.text, height: 1, flexShrink: 0 } },
      truncateDisplay(`${current.title} · ${labels.state[current.state]}`, contentWidth),
    ),
    h("text", { style: { fg: palette.muted, height: 1, flexShrink: 0 } }, labels.readonly),
    h(
      "text",
      {
        id: "session-switch",
        selectable: false,
        onMouseUp: stopped(onSwitch),
        style: { fg: palette.accent, height: 1, flexShrink: 0 },
      },
      labels.switchTo,
    ),
    pendingMain
      ? h(
          "text",
          {
            selectable: false,
            onMouseUp: stopped(controller.back),
            style: { fg: palette.warning, flexShrink: 0 },
          },
          labels.pendingMain,
        )
      : null,
    controller.loading
      ? h("text", { style: { fg: palette.muted } }, labels.loading)
      : controller.transcriptError
        ? h(
            "box",
            { style: { flexDirection: "column" } },
            h(
              "text",
              { style: { fg: palette.danger } },
              `${SESSIONS_COPY.transcriptUnavailable} ${controller.transcriptError}`,
            ),
            h(
              "text",
              {
                selectable: false,
                onMouseUp: stopped(() => controller.open(selected)),
                style: { fg: palette.accent },
              },
              labels.retry,
            ),
          )
        : h(ContentPane, {
            key: selected.sessionId,
            copy,
            focused: true,
            messages,
            terminalWidth: contentWidth,
            emptyText: copy.sidebar.subagents.emptyOutput,
          }),
  );
}
