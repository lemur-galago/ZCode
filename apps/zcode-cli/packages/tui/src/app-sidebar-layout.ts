import { RGBA } from "@mbears/opentui-core";
import { useTerminalDimensions } from "@mbears/opentui-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createSidebarEdgeDrag, keepSidebarWidth, type SidebarEdge } from "./app-sidebar-resize.js";
import type { TuiWriteLayout } from "./types.js";

export const SIDEBAR_WIDTH = 42;
export const SIDEBAR_HORIZONTAL_PADDING_COLUMNS = 1;
export const SIDEBAR_CONTENT_WIDTH = SIDEBAR_WIDTH - SIDEBAR_HORIZONTAL_PADDING_COLUMNS * 2;
const SIDEBAR_AUTO_VISIBLE_BREAKPOINT = 120;
export const SIDEBAR_OVERLAY_BACKGROUND = RGBA.fromInts(0, 0, 0, 70);
// Local patch (sidebar-scroll): the scroll box that carries the sections.
export const SIDEBAR_SCROLLBOX_ID = "sidebar-scroll";
// Local patch (sidebar-mouse-resize): what the main area keeps when the
// sidebar is docked: the minimum app-components.tsx gives it
// (APP_MAIN_MIN_WIDTH, as the width of the action panels is computed from
// it), the padding of its box and the column between the two. A test ties the
// number to that formula. In the narrow overlay the sidebar covers the main
// area and may take the whole width.
export const SIDEBAR_DOCKED_MAIN_RESERVE_COLUMNS = 43;

/** The widths, in columns, the edge of the sidebar may be dragged to. */
export type SidebarWidthLimits = { max: number; min: number };

type SidebarPreference = "auto" | "hidden";
// Local patch (child-sessions-panel): the section of the sessions the current session created.
export type SidebarSectionId =
  | "apis"
  | "mcp"
  | "modifiedFiles"
  | "todos"
  | "subagents"
  | "children";
export type SidebarSectionExpansion = Record<SidebarSectionId, boolean>;
// Local patch (sidebar-fold): the lists that fold their tail behind a "+N more" row.
export type SidebarListId = "apis" | "mcp" | "modifiedFiles" | "todos";
export type SidebarListExpansion = Record<SidebarListId, boolean>;

type SidebarControllerState = {
  narrowOverlayOpen: boolean;
  preference: SidebarPreference;
  sections: SidebarSectionExpansion;
  // Local patch (sidebar-mouse-resize): the width the edge was dragged to;
  // undefined until then, and the sidebar has the stock width.
  width?: number;
};

export type SidebarLayout = {
  overlay: boolean;
  reservedWidth: number;
  visible: boolean;
  wide: boolean;
};

// Local patch (sidebar-mouse-resize): the width the host kept for the sidebar,
// and where a new one is reported for the next run.
export type SidebarControllerOptions = {
  initialSidebarWidth?: number;
  writeLayout?: TuiWriteLayout;
};

type SidebarController = {
  layout: SidebarLayout;
  sections: SidebarSectionExpansion;
  terminalWidth: number;
  toggleSidebarSection: (section: SidebarSectionId) => boolean;
  toggleSidebar: () => boolean;
  // Local patch (sidebar-mouse-resize): the width the sidebar is drawn at, in
  // either layout; how far its edge may go; and the handlers of the edge.
  width: number;
  limits: SidebarWidthLimits;
  edge: SidebarEdge;
};

export const DEFAULT_SIDEBAR_STATE: SidebarControllerState = {
  narrowOverlayOpen: false,
  preference: "auto",
  sections: {
    subagents: true,
    // Local patch (child-sessions-panel).
    children: true,
    apis: true,
    mcp: true,
    modifiedFiles: true,
    todos: true,
  },
};

export function useSidebarController(options: SidebarControllerOptions = {}): SidebarController {
  const { width } = useTerminalDimensions();
  const [state, setState] = useState<SidebarControllerState>(() =>
    storedSidebarState(options.initialSidebarWidth),
  );
  const terminalWidth = Math.floor(width);
  const layout = useMemo(
    () => sidebarLayoutForTerminal(terminalWidth, state),
    [state, terminalWidth],
  );
  // Local patch (sidebar-mouse-resize): the width the sidebar is drawn at,
  // in either layout, and how far its edge may go in this terminal.
  const limits = sidebarWidthLimits(terminalWidth, layout.overlay);
  const sidebarWidth = fitSidebarWidth(state.width, limits);
  const toggleSidebar = useCallback(() => {
    const nextState = toggleSidebarState(state, terminalWidth);
    const nextLayout = sidebarLayoutForTerminal(terminalWidth, nextState);

    setState(nextState);
    return nextLayout.visible;
  }, [state, terminalWidth]);
  const toggleSidebarSection = useCallback(
    (section: SidebarSectionId) => {
      const sections = toggleSidebarSectionState(state.sections, section);
      setState({ ...state, sections });
      return sections[section];
    },
    [state],
  );
  // Local patch (sidebar-mouse-resize): the handlers of the edge are made
  // once and outlive every render, so the drag they hold survives the redraws
  // of its own steps; what a press needs is read at the event, and so is the
  // writer of the host.
  const setSidebarWidth = useCallback((next: number) => {
    setState((current) => ({ ...current, width: next }));
  }, []);
  const edgeState = useRef({ limits, width: sidebarWidth, writeLayout: options.writeLayout });
  const [edge] = useState(() =>
    createSidebarEdgeDrag(
      () => edgeState.current,
      setSidebarWidth,
      (dragged) => keepSidebarWidth(edgeState.current.writeLayout, dragged),
    ),
  );
  useLayoutEffect(() => {
    edgeState.current = { limits, width: sidebarWidth, writeLayout: options.writeLayout };
  });

  return {
    layout,
    sections: state.sections,
    terminalWidth,
    toggleSidebarSection,
    toggleSidebar,
    // Local patch (sidebar-mouse-resize).
    width: sidebarWidth,
    limits,
    edge,
  };
}

/** The state a run starts from: the width the host kept, when it is one. */
function storedSidebarState(initialSidebarWidth: number | undefined): SidebarControllerState {
  const width = storedSidebarWidth(initialSidebarWidth);
  return width === undefined ? DEFAULT_SIDEBAR_STATE : { ...DEFAULT_SIDEBAR_STATE, width };
}

/**
 * How wide the sidebar may be dragged in a terminal `terminalWidth` columns
 * wide. The edge never comes right of the stock width. Docked, the main area
 * keeps its minimum; in the narrow overlay the sidebar may take it all.
 */
export function sidebarWidthLimits(
  terminalWidth: number,
  overlay: boolean,
): SidebarWidthLimits {
  const room = Math.floor(terminalWidth) - (overlay ? 0 : SIDEBAR_DOCKED_MAIN_RESERVE_COLUMNS);
  return { max: Math.max(SIDEBAR_WIDTH, room), min: SIDEBAR_WIDTH };
}

/** The width a host may have kept: whole columns, not below the stock width; anything else is nothing. */
export function storedSidebarWidth(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(SIDEBAR_WIDTH, Math.floor(value));
}

/**
 * The width the sidebar is drawn at: the stock one while it was never
 * dragged, else the dragged one as far as the terminal allows. The terminal
 * narrows what is drawn, never what was dragged.
 */
export function fitSidebarWidth(
  width: number | undefined,
  limits: SidebarWidthLimits,
): number {
  if (width === undefined) return SIDEBAR_WIDTH;
  return Math.min(limits.max, Math.max(limits.min, width));
}

/** The columns the sections of a sidebar `width` columns wide are drawn in. */
export function sidebarContentWidth(width: number): number {
  return width - SIDEBAR_HORIZONTAL_PADDING_COLUMNS * 2;
}

export function sidebarLayoutForTerminal(
  terminalWidth: number,
  state: SidebarControllerState,
): SidebarLayout {
  const wide = isWideSidebarTerminal(terminalWidth);
  const visible = state.narrowOverlayOpen || (state.preference === "auto" && wide);
  const overlay = visible && !wide;

  return {
    overlay,
    // Local patch (sidebar-mouse-resize): the width the edge was dragged to.
    reservedWidth:
      visible && !overlay
        ? fitSidebarWidth(state.width, sidebarWidthLimits(terminalWidth, false))
        : 0,
    visible,
    wide,
  };
}

export function toggleSidebarState(
  state: SidebarControllerState,
  terminalWidth: number,
): SidebarControllerState {
  const layout = sidebarLayoutForTerminal(terminalWidth, state);
  if (layout.visible) {
    return {
      narrowOverlayOpen: false,
      preference: "hidden",
      sections: state.sections,
      // Local patch (sidebar-mouse-resize): hidden or shown, the width stays.
      width: state.width,
    };
  }

  return {
    narrowOverlayOpen: !layout.wide,
    preference: "auto",
    sections: state.sections,
    width: state.width,
  };
}

function isWideSidebarTerminal(terminalWidth: number): boolean {
  return Math.floor(terminalWidth) > SIDEBAR_AUTO_VISIBLE_BREAKPOINT;
}

export function toggleSidebarSectionState(
  sections: SidebarSectionExpansion,
  section: SidebarSectionId,
): SidebarSectionExpansion {
  return {
    ...sections,
    [section]: !sections[section],
  };
}

export function toggleSidebarListExpansion(
  expansion: SidebarListExpansion,
  list: SidebarListId,
): SidebarListExpansion {
  // sidebar-fold: one list at a time, the other lists keep their state.
  return { ...expansion, [list]: !expansion[list] };
}
