import type { McpServerStatus, McpServerStatusKind } from "@zcode/contracts";
import type { TuiCopy } from "@zcode/i18n";
import React from "react";
import type { McpSidebarState } from "./app-model.js";
import { palette } from "./app-model.js";
import { sidebarFoldRow, visibleSidebarRowCount } from "./app-sidebar-fold.js";
import { SIDEBAR_CONTENT_WIDTH } from "./app-sidebar-layout.js";
import { SidebarSectionHeader } from "./app-sidebar-section-header.js";
import { displayWidth, truncateDisplay } from "./app-terminal-width.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const MCP_SERVER_ROW_LIMIT = 5;
const MCP_STATUS_WIDTH = 12;
const MCP_META_WIDTH = 13;
const SIDEBAR_LABEL_WIDTH = 9;
const SIDEBAR_TEXT_ROW_STYLE = { flexShrink: 0, height: 1, truncate: true, wrapMode: "none" };

export function McpSection(props: {
  // Local patch (sidebar-mouse-resize): the columns the section is drawn in;
  // the stock ones unless given.
  contentWidth?: number;
  copy: TuiCopy;
  expanded: boolean;
  // Local patch (sidebar-fold): the servers behind the "+N more" row.
  listExpanded?: boolean;
  mcpStatus: McpSidebarState;
  onToggle?: () => void;
  onToggleList?: () => void;
}): React.ReactElement {
  return h(
    "box",
    {
      style: {
        flexDirection: "column",
        flexShrink: 0,
        marginTop: 1,
      },
    },
    SidebarSectionHeader({
      contentWidth: props.contentWidth,
      expanded: props.expanded,
      onToggle: props.onToggle,
      title: props.copy.sidebar.sections.mcp,
    }),
    ...(props.expanded ? mcpLines(props.copy, props.mcpStatus, props) : []),
  );
}

function mcpLines(
  copy: TuiCopy,
  state: McpSidebarState,
  list: { contentWidth?: number; listExpanded?: boolean; onToggleList?: () => void },
): React.ReactNode[] {
  const contentWidth = list.contentWidth ?? SIDEBAR_CONTENT_WIDTH;
  const entries = Object.entries(state.servers).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const connected = entries.filter(([, server]) => server.status === "connected").length;
  const lines = [
    rowLine(
      contentWidth,
      copy.sidebar.mcp.servers,
      copy.sidebar.mcp.summary({ connected, total: entries.length }),
      "mcp-summary",
    ),
  ];

  if (state.loading && entries.length === 0) {
    lines.push(textLine(copy.sidebar.mcp.loading, palette.muted, "mcp-loading"));
    return lines;
  }
  if (entries.length === 0) {
    lines.push(
      textLine(
        state.error ? copy.sidebar.mcp.loadFailed : copy.sidebar.mcp.empty,
        errorColor(state),
        "mcp-empty",
      ),
    );
    if (state.error) lines.push(textLine(state.error, palette.danger, "mcp-error"));
    return lines;
  }

  const shown = entries.slice(
    0,
    visibleSidebarRowCount(entries.length, MCP_SERVER_ROW_LIMIT, list.listExpanded),
  );
  const columns = mcpColumns(copy, shown, contentWidth);
  for (const [name, status] of shown) {
    lines.push(mcpServerLine(copy, name, status, columns));
    if (status.error) {
      lines.push(
        textLine(
          truncateDisplay(status.error, contentWidth),
          palette.warning,
          `mcp-${name}-error`,
        ),
      );
    }
  }
  const foldRow = sidebarFoldRow({
    count: entries.length - MCP_SERVER_ROW_LIMIT,
    expanded: list.listExpanded,
    list: "mcp",
    moreLabel: copy.sidebar.mcp.more,
    onToggle: list.onToggleList,
  });
  if (foldRow) lines.push(foldRow);
  if (state.error) {
    lines.push(textLine(copy.sidebar.mcp.loadFailed, palette.warning, "mcp-refresh-error"));
  }
  return lines;
}

function mcpServerLine(
  copy: TuiCopy,
  name: string,
  status: McpServerStatus,
  columns: McpColumns,
): React.ReactElement {
  const statusLabel = copy.sidebar.mcp.status[status.status];
  return textLine(
    `${padEndDisplay(statusLabel, MCP_STATUS_WIDTH)} ${truncateDisplay(name, columns.name)} ${truncateDisplay(mcpMeta(copy, status), columns.meta)}`,
    serverStatusColor(status.status),
    `mcp-${name}`,
  );
}

function mcpMeta(copy: TuiCopy, status: McpServerStatus): string {
  return `${status.transport} ${copy.sidebar.mcp.tools(status.toolCount)}`;
}

type McpColumns = { meta: number; name: number };

/**
 * The widths of the name and the meta column of the server rows. At the
 * stock width they are the stock ones. In a wider sidebar the meta column
 * first grows to show the longest of its texts whole, and the name takes
 * the rest.
 */
function mcpColumns(
  copy: TuiCopy,
  shown: [string, McpServerStatus][],
  contentWidth: number,
): McpColumns {
  const stockName = SIDEBAR_CONTENT_WIDTH - MCP_STATUS_WIDTH - MCP_META_WIDTH - 2;
  const extra = contentWidth - SIDEBAR_CONTENT_WIDTH;
  const longestMeta = Math.max(
    MCP_META_WIDTH,
    ...shown.map(([, status]) => displayWidth(mcpMeta(copy, status))),
  );
  const meta = Math.min(MCP_META_WIDTH + extra, longestMeta);
  return { meta, name: stockName + (MCP_META_WIDTH - meta) + extra };
}

function rowLine(
  contentWidth: number,
  label: string,
  value: string,
  key: string,
): React.ReactElement {
  return textLine(
    `${padEndDisplay(label, SIDEBAR_LABEL_WIDTH)} ${truncateDisplay(value, contentWidth - SIDEBAR_LABEL_WIDTH - 1)}`,
    palette.text,
    key,
  );
}

function textLine(value: string, color: string, key: string): React.ReactElement {
  return h("text", { key, style: { ...SIDEBAR_TEXT_ROW_STYLE, fg: color } }, value);
}

function padEndDisplay(value: string, targetCells: number): string {
  const visible = truncateDisplay(value, targetCells);
  return `${visible}${" ".repeat(Math.max(0, targetCells - displayWidth(visible)))}`;
}

function serverStatusColor(status: McpServerStatusKind): string {
  if (status === "connected") return palette.success;
  if (status === "connecting") return palette.accent;
  if (status === "failed") return palette.danger;
  if (status === "untrusted") return palette.warning;
  return palette.muted;
}

function errorColor(state: McpSidebarState): string {
  return state.error ? palette.warning : palette.muted;
}
