// Local patch (child-sessions-panel): the section of the sessions the current session created,
// under the section of the subagents, drawn like it: a header that folds, rows of two lines
// that open on a click, in the width the sidebar has.
//
// The header counts what waits: "Sessions (3) · 1 question · 1 approval". The session that
// created the current one stands above the rows: the way back after a switch to a session.

import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import React from "react";
import { useTerminalDimensions } from "@mbears/opentui-react";
import { palette } from "./app-model.js";
import {
  SESSIONS_COPY,
  sessionsTitle,
  sinceLabel,
  type ChildSessionsController,
} from "./app-session-children.js";
import { SidebarSectionHeader } from "./app-sidebar-section-header.js";
import { SIDEBAR_CONTENT_WIDTH } from "./app-sidebar-layout.js";
// Local patch (approval-scrollbar): the slider of the list is drawn like the one of the sidebar.
import { trackSidebarListScroller } from "./app-transcript-scrollbar.js";
import { truncateDisplay } from "./app-terminal-width.js";
import type { TuiChildSession, TuiChildSessionState } from "./types.js";

const h = React.createElement;
type ClickEvent = { stopPropagation(): void };

/** The color of the line of the state: what waits for the user stands out. */
const STATE_COLORS: Record<TuiChildSessionState, string> = {
  running: palette.accent,
  question: palette.warning,
  approval: palette.warning,
  completed: palette.muted,
  interrupted: palette.muted,
  failed: palette.danger,
  idle: palette.muted,
  offline: palette.muted,
};

/** The second line of a row: the state of the session and how long ago it changed. */
export function sessionStateLine(session: TuiChildSession, now: number): string {
  return `  ${SESSIONS_COPY.state[session.state]} · ${sinceLabel(session.updatedAt, now)}`;
}

export function SessionsSection({
  contentWidth,
  controller,
  expanded,
  onToggle,
  onOpen,
  onOpenCreator,
}: {
  // Local patch (sidebar-mouse-resize): the columns the rows are drawn in; the stock ones
  // unless given.
  contentWidth?: number;
  controller: ChildSessionsController;
  expanded: boolean;
  onToggle(): void;
  onOpen(session: TuiChildSession): void;
  /** The window switches to the session that created the current one. */
  onOpenCreator(creator: TuiChildSession): void;
}): React.ReactElement {
  const { height } = useTerminalDimensions();
  const { items, creator, selected } = controller;
  const labels = SESSIONS_COPY;
  const rowWidth = (contentWidth ?? SIDEBAR_CONTENT_WIDTH) - 1;
  const now = Date.now();
  const contentHeight = (creator ? 1 : 0) + items.length * 2 + (items.length ? 0 : 1);
  const stopped =
    (action: () => void) =>
    (event: ClickEvent): void => {
      event.stopPropagation();
      action();
    };
  return h(
    "box",
    { id: "sessions-section", style: { flexDirection: "column", flexShrink: 0 } },
    h(SidebarSectionHeader, {
      contentWidth,
      title: sessionsTitle(items),
      expanded,
      onToggle,
    }),
    expanded
      ? h(
          "scrollbox",
          {
            id: "sessions-list",
            scrollX: false,
            // Local patch (approval-scrollbar): no stock track over the sidebar; the ref
            // draws the thumb of the list in the colors of the panel.
            ref: trackSidebarListScroller,
            // Local patch (sidebar-scroll): mouse events bubble, so a wheel turn over a list
            // that scrolls itself must not also scroll the sidebar it sits in.
            onMouse: function (
              this: ScrollBoxRenderable,
              event: { stopPropagation(): void; type: string },
            ) {
              if (event.type === "scroll" && this.scrollHeight > this.viewport.height) {
                event.stopPropagation();
              }
            },
            style: {
              height: Math.max(1, Math.min(contentHeight, Math.max(3, height - 22))),
              contentOptions: { flexDirection: "column" },
            },
          },
          creator
            ? h(
                "text",
                {
                  id: "session-creator",
                  selectable: false,
                  onMouseUp: stopped(() => onOpenCreator(creator)),
                  style: {
                    fg: palette.accent,
                    flexShrink: 0,
                    height: 1,
                    wrapMode: "none",
                  },
                },
                truncateDisplay(`↑ ${creator.title}`, rowWidth),
              )
            : null,
          ...items.map((session) => {
            const isSelected = selected?.sessionId === session.sessionId;
            return h(
              "box",
              {
                key: session.sessionId,
                id: `session-${session.sessionId}`,
                onMouseUp: stopped(() => onOpen(session)),
                style: {
                  flexDirection: "column",
                  height: 2,
                  flexShrink: 0,
                  backgroundColor: isSelected ? palette.panel : palette.panelAlt,
                },
              },
              h(
                "text",
                {
                  selectable: false,
                  style: {
                    fg: isSelected ? palette.accent : palette.text,
                    height: 1,
                    wrapMode: "none",
                  },
                },
                truncateDisplay(
                  `${isSelected ? "›" : "·"} ${session.title}${session.live ? "" : " (stored)"}`,
                  rowWidth,
                ),
              ),
              h(
                "text",
                {
                  selectable: false,
                  style: {
                    fg: STATE_COLORS[session.state],
                    height: 1,
                    wrapMode: "none",
                  },
                },
                truncateDisplay(sessionStateLine(session, now), rowWidth),
              ),
            );
          }),
          items.length === 0
            ? h(
                "text",
                { style: { fg: palette.muted, height: 1 } },
                controller.error ? labels.listUnavailable : labels.empty,
              )
            : controller.error
              ? h("text", { style: { fg: palette.danger, height: 1 } }, labels.listUnavailable)
              : null,
        )
      : null,
  );
}
