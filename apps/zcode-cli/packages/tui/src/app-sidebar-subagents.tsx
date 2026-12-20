import type { ScrollBoxRenderable } from "@mbears/opentui-core";
import React from "react";
import { useTerminalDimensions } from "@mbears/opentui-react";
import type { TuiCopy } from "@zcode/i18n";
import { palette } from "./app-model.js";
import { SidebarSectionHeader } from "./app-sidebar-section-header.js";
import { SIDEBAR_CONTENT_WIDTH } from "./app-sidebar-layout.js";
// Local patch (approval-scrollbar): the slider of the list is drawn like the one of the sidebar.
import { trackSidebarListScroller } from "./app-transcript-scrollbar.js";
import { truncateDisplay } from "./app-terminal-width.js";
import type { SubagentItem, SubagentsController } from "./app-subagents.js";

const h = React.createElement;
type ClickEvent = { stopPropagation(): void };

export function SubagentsSection({
  contentWidth,
  controller,
  copy,
  expanded,
  onToggle,
  onOpen,
}: {
  // Local patch (sidebar-mouse-resize): the columns the rows are drawn in;
  // the stock ones unless given.
  contentWidth?: number;
  controller: SubagentsController;
  copy: TuiCopy;
  expanded: boolean;
  onToggle(): void;
  onOpen(item: SubagentItem): void;
}): React.ReactElement {
  const [endedOpen, setEndedOpen] = React.useState(false);
  const { height } = useTerminalDimensions();
  const { directory, selected } = controller;
  const labels = copy.sidebar.subagents;
  const rowWidth = (contentWidth ?? SIDEBAR_CONTENT_WIDTH) - 1;
  const items = [...directory.running, ...(endedOpen ? directory.ended.items : [])];
  const contentHeight =
    items.length * 2 +
    (directory.ended.total ? 1 : 0) +
    (endedOpen && directory.ended.nextCursor ? 1 : 0);
  return h(
    "box",
    { style: { flexDirection: "column", flexShrink: 0, marginTop: 1 } },
    h(SidebarSectionHeader, {
      contentWidth,
      title: `${labels.title} (${directory.running.length})`,
      expanded,
      onToggle,
    }),
    expanded
      ? h(
          "scrollbox",
          {
            id: "subagent-directory",
            scrollX: false,
            // Local patch (approval-scrollbar): no stock track over the sidebar; the ref
            // draws the thumb of the list in the colors of the panel.
            ref: trackSidebarListScroller,
            // Local patch (sidebar-scroll): mouse events bubble, so a wheel turn
            // over a list that scrolls itself must not also scroll the sidebar
            // it sits in.
            onMouse: function (
              this: ScrollBoxRenderable,
              event: { stopPropagation(): void; type: string },
            ) {
              if (event.type === "scroll" && this.scrollHeight > this.viewport.height) {
                event.stopPropagation();
              }
            },
            style: {
              height: Math.max(1, Math.min(contentHeight || 1, Math.max(3, height - 22))),
              contentOptions: { flexDirection: "column" },
            },
          },
          ...items.map((item) =>
            h(
              "box",
              {
                key: item.childSessionId,
                id: `subagent-${item.childSessionId}`,
                onMouseUp: (event: ClickEvent) => {
                  event.stopPropagation();
                  onOpen(item);
                },
                style: {
                  flexDirection: "column",
                  height: 2,
                  flexShrink: 0,
                  backgroundColor:
                    selected?.childSessionId === item.childSessionId
                      ? palette.panel
                      : palette.panelAlt,
                },
              },
              h(
                "text",
                {
                  selectable: false,
                  style: {
                    fg:
                      selected?.childSessionId === item.childSessionId
                        ? palette.accent
                        : palette.text,
                    height: 1,
                    wrapMode: "none",
                  },
                },
                truncateDisplay(
                  `${selected?.childSessionId === item.childSessionId ? "›" : "·"} ${item.title}`,
                  rowWidth,
                ),
              ),
              h(
                "text",
                {
                  selectable: false,
                  style: {
                    fg: item.status === "failed" ? palette.danger : palette.muted,
                    height: 1,
                    wrapMode: "none",
                  },
                },
                truncateDisplay(
                  `  ${item.subagentType} · ${labels.status[item.status]}`,
                  rowWidth,
                ),
              ),
            ),
          ),
          directory.ended.total
            ? h(
                "text",
                {
                  selectable: false,
                  onMouseUp: (event: ClickEvent) => {
                    event.stopPropagation();
                    setEndedOpen((value) => !value);
                  },
                  style: { fg: palette.muted, height: 1 },
                },
                `${endedOpen ? "▼" : "▶"} ${labels.ended(directory.ended.total)}`,
              )
            : null,
          endedOpen && directory.ended.nextCursor
            ? h(
                "text",
                {
                  selectable: false,
                  onMouseUp: (event: ClickEvent) => {
                    event.stopPropagation();
                    void controller.loadMore();
                  },
                  style: { fg: palette.accent, height: 1 },
                },
                labels.more,
              )
            : null,
          contentHeight === 0
            ? h(
                "text",
                { style: { fg: palette.muted, height: 1 } },
                controller.directoryError ? labels.unavailable : labels.empty,
              )
            : null,
        )
      : null,
  );
}
