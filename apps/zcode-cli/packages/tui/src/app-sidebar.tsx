import { TextAttributes } from "@mbears/opentui-core";
import type { TuiCopy } from "@zcode/i18n";
import React from "react";
import type { CacheStats, ContextUsage, SidebarState } from "./app-model.js";
import { DEFAULT_TUI_COPY } from "./app-locale.js";
import { palette } from "./app-model.js";
import { modelDisplayParts } from "./app-model-ref.js";
import { displayWidth, truncateDisplay } from "./app-terminal-width.js";
import { formatNumber } from "./state.js";
import { ApiSection } from "./app-sidebar-api.js";
import { sidebarFoldRow, visibleSidebarRowCount } from "./app-sidebar-fold.js";
import { McpSection } from "./app-sidebar-mcp.js";
import { ModifiedFilesSection } from "./app-sidebar-modified-files.js";
import {
  SIDEBAR_SCROLLBAR_ID,
  SIDEBAR_SCROLLBAR_WIDTH,
  drawSidebarScrollbar,
  sidebarScrollbarDrag,
  sidebarScrollbarMouseDown,
  sidebarScrollbarMove,
  sidebarScrollbarMouseUp,
  sidebarScrollbarScroll,
  trackSidebarScroller,
} from "./app-sidebar-scrollbar.js";
import { SidebarSectionHeader } from "./app-sidebar-section-header.js";
import { SubagentsSection } from "./app-sidebar-subagents.js";
import type { SubagentItem, SubagentsController } from "./app-subagents.js";
// Local patch (child-sessions-panel).
import { SessionsSection } from "./app-sidebar-children.js";
import { sessionItem, type ChildSessionsController } from "./app-session-children.js";
import type { TuiChildSession } from "./types.js";
// Local patch (sidebar-mouse-resize): the drag handle on the left edge.
import {
  SIDEBAR_EDGE_ID,
  SIDEBAR_EDGE_OUTSIDE_COLUMNS,
  SIDEBAR_EDGE_WIDTH,
  type SidebarEdge,
} from "./app-sidebar-resize.js";
import {
  SIDEBAR_HORIZONTAL_PADDING_COLUMNS,
  SIDEBAR_SCROLLBOX_ID,
  SIDEBAR_WIDTH,
  sidebarContentWidth,
  type SidebarListExpansion,
  type SidebarListId,
  type SidebarSectionId,
  type SidebarSectionExpansion,
} from "./app-sidebar-layout.js";
// Local patch (panel-memo).
import type { TuiThemeTokens } from "./theme/index.js";

export { SIDEBAR_CONTENT_WIDTH } from "./app-sidebar-layout.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const SIDEBAR_LABEL_WIDTH = 9;
const SIDEBAR_TODO_MARKER_WIDTH = 4;
const SIDEBAR_TODO_ROW_LIMIT = 6;
// Local patch (sidebar-scrollbar): the workspace footer is one row; the
// scrollbar column ends above it.
const SIDEBAR_FOOTER_ROWS = 1;
const SIDEBAR_TEXT_ROW_STYLE = { flexShrink: 0, height: 1, truncate: true, wrapMode: "none" };
const PRODUCT_NAME = "ZCode";
const PRODUCT_NAME_WIDTH = displayWidth(PRODUCT_NAME);
const DEFAULT_PRODUCT_VERSION = "0.0.0";
const DEFAULT_MCP_STATUS = { loading: false, servers: {} };

export type SidebarProps = SidebarState & {
  // Local patch (child-sessions-panel): with the sessions the current session created, when
  // the host reads them.
  subagents?: SubagentsController & { sessions?: ChildSessionsController };
  onOpenSubagent?: (item: SubagentItem) => void;
  /** The window switches to the session that created the current one. */
  onOpenCreator?: (creator: TuiChildSession) => void;
  copy?: TuiCopy;
  developerMode?: boolean;
  onToggleSection?: (section: SidebarSectionId) => void;
  sectionExpansion?: SidebarSectionExpansion;
  version?: string;
  // Local patch (adddir-command): click handler + count for the workspace row
  // add-directory trigger ("➕" pinned to the row's right edge).
  onAddDirClick?: () => void;
  additionalDirectoryCount?: number;
  // Local patch (adddir-count-click): a click on the count "(+N)" of the footer
  // lists the additional directories.
  onListDirsClick?: () => void;
  // Local patch (sidebar-fold): which folded lists ("+N more") are unfolded,
  // and the handler a click on such a row wakes.
  listExpansion?: Partial<SidebarListExpansion>;
  onToggleList?: (list: SidebarListId) => void;
  // Local patch (panel-memo): the theme the sidebar is drawn in. Its colors
  // are read from the active theme, which the app sets before the view
  // renders; the prop is what makes the memoized sidebar (MemoizedSidebar in
  // app-view.tsx) draw itself again when the theme changes. It is the built-in
  // theme object of the active mode, so it changes only on a switch.
  theme?: TuiThemeTokens;
  // Local patch (sidebar-mouse-resize): the width in columns - the stock one
  // unless the edge was dragged - and the handlers of the edge, the drag
  // handle; without them there is no handle.
  width?: number;
  edge?: SidebarEdge;
};

export function Sidebar(props: SidebarProps): React.ReactElement {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const developerMode = props.developerMode === true;
  // Local patch (sidebar-mouse-resize): the sections are drawn in the width
  // minus the padding on both sides.
  const width = props.width ?? SIDEBAR_WIDTH;
  const contentWidth = sidebarContentWidth(width);
  return h(
    "box",
    {
      style: {
        backgroundColor: palette.panelAlt,
        border: false,
        flexDirection: "column",
        flexShrink: 0,
        height: "100%",
        // Local patch (sidebar-scroll): the sections scroll and the workspace
        // footer stays pinned.
        padding: SIDEBAR_HORIZONTAL_PADDING_COLUMNS,
        // Local patch (sidebar-mouse-resize): the dragged width, else the stock one.
        width,
      },
    },
    // Local patch (sidebar-mouse-resize): the left edge, the drag handle. It
    // lies over the padding column and the column outside the sidebar, draws
    // nothing, and covers no part of the sections.
    props.edge
      ? h("box", {
          id: SIDEBAR_EDGE_ID,
          key: "sidebar-edge",
          onMouseDown: props.edge.mouseDown,
          onMouseDrag: props.edge.mouseDrag,
          onMouseOut: props.edge.mouseOut,
          onMouseUp: props.edge.mouseUp,
          selectable: false,
          style: {
            bottom: 0,
            left: -SIDEBAR_EDGE_OUTSIDE_COLUMNS,
            position: "absolute",
            top: 0,
            width: SIDEBAR_EDGE_WIDTH,
          },
        })
      : null,
    h(
      "scrollbox",
      {
        id: SIDEBAR_SCROLLBOX_ID,
        focused: false,
        scrollX: false,
        // Local patch (sidebar-scrollbar): the ref hides the stock slider; the
        // column next to this element draws the thumb instead.
        ref: trackSidebarScroller,
        // No explicit width or height here: OpenTUI makes a sized box rigid
        // (flexShrink 0), and the box must shrink to the space the footer
        // leaves. It stretches to the inner width of the sidebar instead.
        style: {
          flexGrow: 1,
          minHeight: 0,
        },
      },
      h(
        "box",
        { style: { flexDirection: "column", width: contentWidth } },
        productVersionHeader(props.version, contentWidth),
        ...(developerMode
          ? [
              h(
                "text",
                { key: "developer-subtitle", style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.muted } },
                copy.sidebar.shellSubtitle,
              ),
            ]
          : []),
        sidebarSection(copy.sidebar.sections.status, statusLines(props, contentWidth)),
        props.subagents
          ? h(SubagentsSection, {
              controller: props.subagents,
              contentWidth,
              copy,
              expanded: props.sectionExpansion?.subagents ?? true,
              onToggle: () => props.onToggleSection?.("subagents"),
              onOpen: props.onOpenSubagent ?? props.subagents.open,
            })
          : null,
        // Local patch (child-sessions-panel): the sessions the current session created, under
        // the subagents.
        props.subagents?.sessions
          ? h(SessionsSection, {
              controller: props.subagents.sessions,
              contentWidth,
              expanded: props.sectionExpansion?.children ?? true,
              onToggle: () => props.onToggleSection?.("children"),
              onOpen: (session: TuiChildSession) => {
                // The session goes the way a subagent goes: through the one open of the app,
                // which also closes the overlay of a narrow terminal.
                const item = sessionItem(session);
                if (props.onOpenSubagent) props.onOpenSubagent(item);
                else props.subagents!.open(item);
              },
              onOpenCreator: (creator: TuiChildSession) => props.onOpenCreator?.(creator),
            })
          : null,
        ...(developerMode ? [sidebarSection(copy.sidebar.sections.run, runLines(props, contentWidth))] : []),
        McpSection({
          contentWidth,
          copy,
          expanded: props.sectionExpansion?.mcp ?? true,
          mcpStatus: props.mcpStatus ?? DEFAULT_MCP_STATUS,
          onToggle: () => props.onToggleSection?.("mcp"),
          listExpanded: props.listExpansion?.mcp,
          onToggleList: props.onToggleList && (() => props.onToggleList?.("mcp")),
        }),
        ModifiedFilesSection({
          contentWidth,
          copy,
          expanded: props.sectionExpansion?.modifiedFiles ?? true,
          files: props.modifiedFiles,
          onToggle: () => props.onToggleSection?.("modifiedFiles"),
          listExpanded: props.listExpansion?.modifiedFiles,
          onToggleList: props.onToggleList && (() => props.onToggleList?.("modifiedFiles")),
        }),
        ...(developerMode ? [sidebarSection(copy.sidebar.sections.context, contextLines(props, contentWidth))] : []),
        sidebarSection(copy.sidebar.sections.todos, todoLines(props, contentWidth), {
          expanded: props.sectionExpansion?.todos ?? true,
          onToggle: () => props.onToggleSection?.("todos"),
        }),
        ...(developerMode
          ? [
              ApiSection({
                contentWidth,
                copy,
                expanded: props.sectionExpansion?.apis ?? true,
                networkRequests: props.networkRequests,
                onToggle: () => props.onToggleSection?.("apis"),
                usage: props.usage,
                listExpanded: props.listExpansion?.apis,
                onToggleList: props.onToggleList && (() => props.onToggleList?.("apis")),
              }),
            ]
          : []),
      ),
    ),
    // Local patch (sidebar-scrollbar): the thumb of the sidebar, in the right
    // padding column. It is positioned over the padding on purpose: the scroll
    // box above must stay without a size (see there), and this way the column
    // covers no part of it. It ends where the footer begins.
    h("box", {
      id: SIDEBAR_SCROLLBAR_ID,
      key: "sidebar-scrollbar",
      onMouseDown: sidebarScrollbarMouseDown,
      onMouseDrag: sidebarScrollbarDrag,
      onMouseMove: sidebarScrollbarMove,
      onMouseUp: sidebarScrollbarMouseUp,
      onMouseScroll: sidebarScrollbarScroll,
      renderAfter: drawSidebarScrollbar,
      selectable: false,
      style: {
        bottom: SIDEBAR_HORIZONTAL_PADDING_COLUMNS + SIDEBAR_FOOTER_ROWS,
        position: "absolute",
        right: 0,
        top: SIDEBAR_HORIZONTAL_PADDING_COLUMNS,
        width: SIDEBAR_SCROLLBAR_WIDTH,
      },
      thumbColor: palette.muted,
    }),
    // Local patch (adddir-command): the always-visible workspace footer gets a
    // clickable "➕" pinned to its right edge (opens the folder picker, same as the
    // composer-status badge) and shows the additional-directory count.
    props.onAddDirClick
      ? workspaceFooterWithAddDir(props, contentWidth)
      : h(
          "text",
          { key: "workspace-footer", style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.muted } },
          workspaceFooterLabel(props, contentWidth),
        ),
  );
}

function workspaceFooterWithAddDir(
  props: SidebarProps,
  contentWidth: number,
): React.ReactElement {
  const count = props.additionalDirectoryCount ?? 0;
  const countText = count > 0 ? `(+${count}) ` : "";
  const listDirs = props.onListDirsClick;
  const labelBudget = Math.max(
    1,
    contentWidth - SIDEBAR_ADD_DIR_GLYPH_WIDTH - displayWidth(countText),
  );
  return h(
    "box",
    {
      key: "workspace-footer",
      style: { flexDirection: "row", flexShrink: 0, height: 1, width: contentWidth },
    },
    h(
      "text",
      {
        key: "workspace-footer-label",
        style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.muted },
      },
      truncateDisplay(workspaceFooterValue(props), labelBudget),
    ),
    h("box", { key: "workspace-footer-spacer", style: { flexGrow: 1, minHeight: 0 } }),
    countText
      ? h(
          "text",
          {
            key: "workspace-footer-count",
            // Local patch (adddir-count-click): the count lists the folders.
            onMouseDown: listDirs &&
              ((event: { preventDefault: () => void; stopPropagation: () => void }) => {
                event.preventDefault();
                event.stopPropagation();
                listDirs();
              }),
            style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.accent },
          },
          countText,
        )
      : null,
    h(
      "text",
      {
        key: "workspace-footer-add",
        onMouseDown: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
          event.preventDefault();
          event.stopPropagation();
          props.onAddDirClick?.();
        },
        style: {
          ...SIDEBAR_TEXT_ROW_STYLE,
          fg: palette.accent,
          width: SIDEBAR_ADD_DIR_GLYPH_WIDTH,
        },
      },
      SIDEBAR_ADD_DIR_GLYPH,
    ),
  );
}

function workspaceFooterValue(props: SidebarProps): string {
  const workspace = props.workspaceDirectory ?? "-";
  const branch = props.workspaceGitBranch;
  return branch ? `${workspace}:${branch}` : workspace;
}

function productVersionHeader(
  version: string | undefined,
  contentWidth: number,
): React.ReactElement {
  return h(
    "box",
    {
      key: "product-version",
      style: {
        flexDirection: "row",
        flexShrink: 0,
        height: 1,
        width: contentWidth,
      },
    },
    h(
      "text",
      {
        key: "product-name",
        style: {
          ...SIDEBAR_TEXT_ROW_STYLE,
          attributes: TextAttributes.BOLD,
          fg: palette.accent,
          width: PRODUCT_NAME_WIDTH,
        },
      },
      PRODUCT_NAME,
    ),
    h(
      "text",
      {
        key: "product-version",
        style: {
          ...SIDEBAR_TEXT_ROW_STYLE,
          fg: palette.muted,
          width: contentWidth - PRODUCT_NAME_WIDTH,
        },
      },
      ` ${version ?? DEFAULT_PRODUCT_VERSION}`,
    ),
  );
}

function sidebarSection(
  title: string,
  children: React.ReactNode[],
  collapse?: { expanded: boolean; onToggle: () => void },
): React.ReactElement {
  return h(
    "box",
    {
      key: title,
      style: {
        flexDirection: "column",
        flexShrink: 0,
        marginTop: 1,
      },
    },
    collapse
      ? SidebarSectionHeader({ ...collapse, title })
      : h(
          "text",
          {
            style: {
              ...SIDEBAR_TEXT_ROW_STYLE,
              attributes: TextAttributes.BOLD,
              fg: palette.accent,
            },
          },
          title,
        ),
    ...((collapse?.expanded ?? true) ? children : []),
  );
}

function statusLines(props: SidebarProps, contentWidth: number): React.ReactNode[] {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const lines = [
    textLine(
      truncateDisplay(props.status, contentWidth),
      props.busy ? palette.accent : palette.text,
      "status",
    ),
    rowLine(contentWidth, copy.sidebar.status.last, props.lastEvent, "last"),
  ];

  for (const detail of props.statusDetails.slice(0, 2)) {
    lines.push(
      textLine(truncateDisplay(detail, contentWidth), palette.warning, `detail-${detail}`),
    );
  }
  if (props.lastError) {
    lines.push(
      textLine(truncateDisplay(props.lastError, contentWidth), palette.danger, "error"),
    );
  }
  return lines;
}

function runLines(props: SidebarProps, contentWidth: number): React.ReactNode[] {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const modelParts = modelDisplayParts(props.model);
  return [
    rowLine(contentWidth, copy.sidebar.run.mode, props.mode, "mode"),
    rowLine(contentWidth, copy.sidebar.run.provider, modelParts.provider, "provider"),
    rowLine(contentWidth, copy.sidebar.run.model, modelParts.model, "model"),
    rowLine(contentWidth, copy.sidebar.run.thought, props.thoughtLevel, "thought"),
    // Local patch (adddir-command): the workspace row grows a clickable "➕"
    // pinned to its right edge (opens the folder picker, same as the
    // composer-status badge) and shows the additional-directory count. Emoji
    // glyph: 2 terminal cells (displayWidth undercounts astral emoji).
    props.onAddDirClick
      ? workspaceRowWithAddDir(props, contentWidth)
      : rowLine(
          contentWidth,
          copy.sidebar.run.workspace,
          props.workspaceDirectory ?? "-",
          "workspace",
        ),
    rowLine(contentWidth, copy.sidebar.run.turn, props.activeTurnId ?? "-", "turn"),
    rowLine(contentWidth, copy.sidebar.run.trace, props.traceId ?? "-", "trace"),
    rowLine(contentWidth, copy.sidebar.run.messages, String(props.messageCount), "messages"),
    rowLine(
      contentWidth,
      copy.sidebar.run.draft,
      props.draft ? copy.sidebar.run.draftChars(props.draft.length) : copy.sidebar.run.draftEmpty,
      "draft",
    ),
  ];
}

const SIDEBAR_ADD_DIR_GLYPH = "➕";
const SIDEBAR_ADD_DIR_GLYPH_WIDTH = 2;

function workspaceRowWithAddDir(
  props: SidebarProps,
  contentWidth: number,
): React.ReactElement {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const count = props.additionalDirectoryCount ?? 0;
  const countText = count > 0 ? `(+${count}) ` : "";
  const valueBudget = Math.max(
    1,
    rowValueWidth(contentWidth) - SIDEBAR_ADD_DIR_GLYPH_WIDTH - displayWidth(countText),
  );
  return h(
    "box",
    { key: "workspace", style: { flexDirection: "row", flexShrink: 0, height: 1 } },
    h(
      "text",
      {
        key: "workspace-value",
        style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.text },
      },
      `${padEndDisplay(copy.sidebar.run.workspace, SIDEBAR_LABEL_WIDTH)} ${truncateDisplay(
        props.workspaceDirectory ?? "-",
        valueBudget,
      )}`,
    ),
    h("box", { key: "workspace-spacer", style: { flexGrow: 1, minHeight: 0 } }),
    countText
      ? h(
          "text",
          {
            key: "workspace-count",
            style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: palette.accent },
          },
          countText,
        )
      : null,
    h(
      "text",
      {
        key: "workspace-add",
        onMouseDown: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
          event.preventDefault();
          event.stopPropagation();
          props.onAddDirClick?.();
        },
        style: {
          ...SIDEBAR_TEXT_ROW_STYLE,
          fg: palette.accent,
          width: SIDEBAR_ADD_DIR_GLYPH_WIDTH,
        },
      },
      SIDEBAR_ADD_DIR_GLYPH,
    ),
  );
}

function contextLines(props: SidebarProps, contentWidth: number): React.ReactNode[] {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const usage = props.usage;
  return [
    rowLine(
      contentWidth,
      copy.sidebar.context.window,
      formatOptionalNumber(props.contextUsage.contextWindow),
      "window",
    ),
    rowLine(contentWidth, copy.sidebar.context.used, contextUsedLabel(props.contextUsage), "used"),
    rowLine(
      contentWidth,
      copy.sidebar.context.tokens,
      usage ? `${formatNumber(usage.totalTokens)} ${copy.sidebar.cache.total}` : "-",
      "tokens",
    ),
    rowLine(
      contentWidth,
      copy.sidebar.context.inputOutput,
      usage
        ? `${formatNumber(usage.inputTokens)} in / ${formatNumber(usage.outputTokens)} out`
        : "-",
      "io",
    ),
    rowLine(
      contentWidth,
      copy.sidebar.context.reason,
      usage ? formatNumber(usage.reasoningTokens) : "-",
      "reason",
    ),
    rowLine(
      contentWidth,
      copy.sidebar.context.cache,
      cacheHitLabel(usage, props.cacheStats, copy),
      "cache",
    ),
    rowLine(
      contentWidth,
      copy.sidebar.context.cacheReadWrite,
      cacheReadWriteLabel(usage, props.cacheStats, copy),
      "cache-rw",
    ),
  ];
}

function todoLines(props: SidebarProps, contentWidth: number): React.ReactNode[] {
  const copy = props.copy ?? DEFAULT_TUI_COPY;
  const completed = props.todos.filter((todo) => todo.status === "completed").length;
  const lines = [
    rowLine(
      contentWidth,
      copy.sidebar.todos.progress,
      `${completed}/${props.todos.length}`,
      "todo-progress",
    ),
  ];

  if (props.todos.length === 0) {
    lines.push(textLine(copy.sidebar.todos.empty, palette.muted, "todo-empty"));
    return lines;
  }

  for (const [index, todo] of props.todos
    .slice(0, visibleSidebarRowCount(props.todos.length, SIDEBAR_TODO_ROW_LIMIT, props.listExpansion?.todos))
    .entries()) {
    lines.push(
      textLine(
        `${todoMarker(todo.status)} ${truncateDisplay(todo.content, contentWidth - SIDEBAR_TODO_MARKER_WIDTH)}`,
        todoColor(todo.status),
        `todo-${index}-${todo.content}`,
      ),
    );
  }
  const foldRow = sidebarFoldRow({
    count: props.todos.length - SIDEBAR_TODO_ROW_LIMIT,
    expanded: props.listExpansion?.todos,
    list: "todos",
    moreLabel: copy.sidebar.todos.more,
    onToggle: props.onToggleList && (() => props.onToggleList?.("todos")),
  });
  if (foldRow) lines.push(foldRow);
  return lines;
}

/** The columns the value of a "label value" row has. */
function rowValueWidth(contentWidth: number): number {
  return contentWidth - SIDEBAR_LABEL_WIDTH - 1;
}

function rowLine(
  contentWidth: number,
  label: string,
  value: string,
  key: string,
): React.ReactElement {
  return textLine(
    `${padEndDisplay(label, SIDEBAR_LABEL_WIDTH)} ${truncateDisplay(value, rowValueWidth(contentWidth))}`,
    palette.text,
    key,
  );
}

function textLine(value: string, color: string, key: string): React.ReactElement {
  // Yoga can shrink sidebar text rows to 0 height under pressure while the
  // native text buffer still draws glyph tails into the next row.
  return h("text", { key, style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: color } }, value);
}

function padEndDisplay(value: string, targetCells: number): string {
  const visible = truncateDisplay(value, targetCells);
  return `${visible}${" ".repeat(Math.max(0, targetCells - displayWidth(visible)))}`;
}

function contextUsedLabel(contextUsage: ContextUsage): string {
  const used = contextUsage.contextUsed;
  const window = contextUsage.contextWindow;
  if (used === undefined && window === undefined) return "-";
  if (used !== undefined && window !== undefined && window > 0) {
    return `${formatNumber(used)} (${formatPercent(used / window)})`;
  }
  if (used !== undefined) return formatNumber(used);
  return "-";
}

function cacheHitLabel(
  usage: SidebarState["usage"],
  cacheStats: CacheStats | undefined,
  copy: TuiCopy,
): string {
  if (usage && usage.inputTokens > 0) {
    return `${formatPercent(usage.cacheReadTokens / usage.inputTokens)} ${copy.sidebar.cache.hit}`;
  }
  if (cacheStats?.lastCacheHit !== undefined) {
    return cacheStats.lastCacheHit ? copy.sidebar.cache.lastHit : copy.sidebar.cache.lastMiss;
  }
  return "-";
}

function cacheReadWriteLabel(
  usage: SidebarState["usage"],
  cacheStats: CacheStats | undefined,
  copy: TuiCopy,
): string {
  const read = usage?.cacheReadTokens ?? cacheStats?.cacheReadTokens;
  const write = usage?.cacheWriteTokens;
  if (read === undefined && write === undefined) return "-";
  return copy.sidebar.cache.readWrite({
    read: formatOptionalNumber(read),
    write: formatOptionalNumber(write),
  });
}

function workspaceFooterLabel(props: SidebarProps, contentWidth: number): string {
  return truncateDisplay(workspaceFooterValue(props), contentWidth);
}

function formatOptionalNumber(value: number | undefined): string {
  return value === undefined ? "-" : formatNumber(value);
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "-";
  return `${Math.round(value * 100)}%`;
}

function todoMarker(status: "completed" | "in_progress" | "pending"): string {
  if (status === "completed") return "[x]";
  if (status === "in_progress") return "[>]";
  return "[ ]";
}

function todoColor(status: "completed" | "in_progress" | "pending"): string {
  if (status === "completed") return palette.muted;
  if (status === "in_progress") return palette.accent;
  return palette.text;
}
