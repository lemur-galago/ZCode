import { TextAttributes } from "@mbears/opentui-core";
import React from "react";
import { palette } from "./app-model.js";
import { SIDEBAR_CONTENT_WIDTH } from "./app-sidebar-layout.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

const EXPANDED_MARKER = "▼";
const COLLAPSED_MARKER = "▶";

// Local patch (sidebar-header-theme-color): the text color is read when the
// header is drawn. A module-level constant kept the color of the default dark
// theme, which made every section header of the sidebar invisible on the light
// theme - the headers are the collapse toggles of the sections.
function sidebarSectionHeaderStyle(contentWidth: number): Record<string, unknown> {
  return {
    attributes: TextAttributes.BOLD,
    fg: palette.text,
    flexShrink: 0,
    height: 1,
    truncate: true,
    width: contentWidth,
    wrapMode: "none",
  };
}

type MouseEventLike = {
  stopPropagation?: () => void;
};

export function SidebarSectionHeader(props: {
  // Local patch (sidebar-mouse-resize): the columns the header is drawn in;
  // the stock ones unless given.
  contentWidth?: number;
  expanded: boolean;
  onToggle?: () => void;
  title: string;
}): React.ReactElement {
  const marker = props.expanded ? EXPANDED_MARKER : COLLAPSED_MARKER;
  return h(
    "text",
    {
      onMouseUp: (event: MouseEventLike) => {
        event.stopPropagation?.();
        props.onToggle?.();
      },
      selectable: false,
      style: sidebarSectionHeaderStyle(props.contentWidth ?? SIDEBAR_CONTENT_WIDTH),
    },
    `${marker} ${props.title}`,
  );
}
