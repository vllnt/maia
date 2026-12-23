"use client";

import { useCallback, useRef, useState } from "react";

import {
  type DockApi,
  type DockLayout,
  HOME_DOCK,
  type PaneKind,
} from "../../dock";
import {
  type FrameMode,
  frontSheetOf,
  type PaneGroup,
  type Sheet,
  type SheetsOpen,
} from "../../frame";
import { useShellPath } from "../../navigation";

export type Overlay =
  "about" | "panel-drawer" | "rail-drawer" | "shortcuts" | undefined;

/** Which drawer or sheet is open; a navigation closes the drawers. */
export const useOverlay = () => {
  const pathname = useShellPath();
  const [drawer, setDrawer] = useState<Overlay>();
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (drawer !== "shortcuts") setDrawer(undefined);
  }
  const returnFocus = useRef<HTMLElement>(null);
  const setOverlay = useCallback((next: Overlay) => {
    if (next === "shortcuts" && document.activeElement instanceof HTMLElement)
      returnFocus.current = document.activeElement;
    setDrawer(next);
  }, []);
  return { overlay: drawer, returnFocus, setOverlay };
};

/**
 * On a phone, which dock sheet shows while both are open: the one opened
 * last, until the person switches. `show` brings the other one forward.
 */
export const useFrontSheet = (now: SheetsOpen) => {
  const [state, setState] = useState<{
    readonly front?: Sheet;
    readonly seen: SheetsOpen;
  }>(() => {
    const front = frontSheetOf(now, now);
    return front === undefined ? { seen: now } : { front, seen: now };
  });
  const { front: shown, seen } = state;
  let front = shown;
  if (seen.bottom !== now.bottom || seen.panel !== now.panel) {
    front = frontSheetOf(seen, now, shown);
    setState(front === undefined ? { seen: now } : { front, seen: now });
  }
  return {
    front,
    show: (sheet: Sheet) => {
      setState({ front: sheet, seen: now });
    },
  };
};

type ToggleParts = {
  /** The page has the right panel (`hasProjectPanel`); without it the panel stays shut. */
  readonly allowPanel: boolean;
  readonly dock: Pick<
    DockApi,
    | "focusTerminal"
    | "isOpen"
    | "layout"
    | "open"
    | "setCollapsed"
    | "toggle"
    | "toggleMaximized"
  >;
  readonly mode: FrameMode;
  readonly overlay: Omit<ReturnType<typeof useOverlay>, "returnFocus">;
  readonly row: Pick<PaneGroup, "collapsed" | "toggle">;
};

/** Folds or unfolds the right dock; below desktop width, opens or closes its drawer. */
const flipPanel = ({
  dock,
  mode,
  panelOpen,
  setOverlay,
}: Pick<ToggleParts, "dock" | "mode"> & {
  readonly panelOpen: boolean;
  readonly setOverlay: (overlay: Overlay) => void;
}) => {
  if (mode === "desktop") dock.toggle("right");
  else if (panelOpen) setOverlay(undefined);
  else {
    setOverlay("panel-drawer");
    dock.setCollapsed("right", false);
  }
};

/** Folds the Session tab's dock while the tab shows, else opens it in its dock: the right one (the drawer below desktop width) on a page that has it. */
const sessionToggleOf =
  ({ allowPanel, dock, mode, overlay }: ToggleParts, panelOpen: boolean) =>
  () => {
    const right = !dock.layout.bottom.panes.includes("session");
    const shown = right ? panelOpen : dock.isOpen("bottom");
    const active = dock.layout[right ? "right" : "bottom"].active;
    if (
      right &&
      !shown &&
      allowPanel &&
      dock.layout.right.panes.includes("session")
    ) {
      flipPanel({ dock, mode, panelOpen, setOverlay: overlay.setOverlay });
    } else if (shown && active === "session") {
      if (right)
        flipPanel({ dock, mode, panelOpen, setOverlay: overlay.setOverlay });
      else dock.setCollapsed("bottom", true);
    } else if (!right || allowPanel) {
      dock.open("session");
      if (right && mode !== "desktop") overlay.setOverlay("panel-drawer");
    }
  };

/** The dock a pane sits in, else the one it opens in. */
const dockOfPane = (layout: DockLayout, pane: PaneKind) => {
  if (layout.right.panes.includes(pane)) return "right";
  if (layout.bottom.panes.includes(pane)) return "bottom";
  return HOME_DOCK[pane];
};

/**
 * Opens or focuses a tool's pane where it sits (the Tools menu and its
 * keys). Below desktop width a right pane shows in the drawer, and a bottom
 * pane shuts the drawer that would cover it; a maximized right dock already
 * fills the centre, so it needs no drawer. A page without the right panel
 * opens no right pane.
 */
const toolOpenerOf =
  ({ allowPanel, dock, mode, overlay }: ToggleParts) =>
  (pane: PaneKind) => {
    const right = dockOfPane(dock.layout, pane) === "right";
    if (right && !allowPanel) return;
    dock.open(pane);
    if (mode === "desktop") return;
    const maximized = right && dock.layout.maximized === "right";
    if (!maximized) overlay.setOverlay(right ? "panel-drawer" : undefined);
  };

/** The right panel shows when the page has one and its dock (a drawer below desktop width) is open. */
const panelOpenOf = ({
  allowPanel,
  dock,
  mode,
  overlay,
}: Omit<ToggleParts, "row">) =>
  allowPanel &&
  dock.isOpen("right") &&
  (mode === "desktop" || overlay.overlay === "panel-drawer");

/**
 * The frame's toggles: the rail, both docks, maximizing the right one, the
 * Session tab and the tools' panes. The rail
 * is a pane (a drawer on phones); the docks keep their own open state, and
 * below desktop width the right dock shows in a drawer, open while both the
 * drawer and the dock are open.
 */
export const togglesOf = (parts: ToggleParts) => {
  const { allowPanel, dock, mode, overlay, row } = parts;
  const { setOverlay } = overlay;
  const panelOpen = panelOpenOf({ allowPanel, dock, mode, overlay });
  const railOpen =
    mode === "mobile"
      ? overlay.overlay === "rail-drawer"
      : !row.collapsed("rail");
  return {
    bottomOpen: dock.isOpen("bottom"),
    focusTerminal: dock.focusTerminal,
    openTool: toolOpenerOf(parts),
    panelOpen,
    railOpen,
    toggleBottom: () => {
      dock.toggle("bottom");
    },
    // The right dock fills the centre; a phone has no room beside it to give back.
    toggleMaximize: () => {
      if (allowPanel && mode !== "mobile") dock.toggleMaximized("right");
    },
    togglePanel: () => {
      if (allowPanel) flipPanel({ dock, mode, panelOpen, setOverlay });
    },
    toggleRail: () => {
      if (mode === "mobile") setOverlay(railOpen ? undefined : "rail-drawer");
      else row.toggle("rail");
    },
    toggleSession: sessionToggleOf(parts, panelOpen),
  };
};
