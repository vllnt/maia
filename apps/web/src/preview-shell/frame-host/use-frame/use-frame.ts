"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { DEFAULT_WORKSPACE_ID, EMPTY_DATA, type PreviewData } from "../..";
import type { SendOptions } from "../../conversation";
import {
  type DockApi,
  type DockLayout,
  HOME_DOCK,
  type PaneKind,
} from "../../dock";
import {
  activeLayer,
  type FrameMode,
  frameModeOf,
  frontSheetOf,
  isDesktopApp,
  isMacPlatform,
  isTextField,
  isVisible,
  type KeyState,
  onViewportChange,
  onWindowKeys,
  type PaneGroup,
  resolveKey,
  type Route,
  type Sheet,
  type SheetsOpen,
  type ShortcutAction,
  tabStops,
  useShellMenuBinder,
  useShellSource,
  viewportWidth,
} from "../../frame";
import { useBackCloses, useShellPath } from "../../navigation";

import { FRAME_KEYS } from "./keys";

const desktopOnServer = (): FrameMode => "desktop";
const notMacOnServer = () => false;

/** Desktop, tablet or mobile, from the window's width; desktop while server-rendering. */
export const useFrameMode = () =>
  useSyncExternalStore(
    onViewportChange,
    () => frameModeOf(viewportWidth()),
    desktopOnServer,
  );

/**
 * Whether to print ⌘ rather than Ctrl. The platform never changes; the
 * viewport subscription lets React read it after hydration.
 */
export const useIsMac = () =>
  useSyncExternalStore(onViewportChange, isMacPlatform, notMacOnServer);

const notDesktopOnServer = () => false;

/** Whether the page runs in the Desktop app; false while server-rendering. */
export const useIsDesktopApp = () =>
  useSyncExternalStore(onViewportChange, isDesktopApp, notDesktopOnServer);

/** The Workspace a route names, if it names one. */
const namedWorkspaceOf = (route: Route | undefined) =>
  route !== undefined && "workspaceId" in route ? route.workspaceId : undefined;

/**
 * The Workspace a route names; outside a Workspace (Settings), the one whose
 * data the page shows, which the source picks from the Node's Workspaces.
 */
export const workspaceIdOf = (
  route: Route | undefined,
  data?: Pick<PreviewData, "workspaceId">,
) => namedWorkspaceOf(route) ?? data?.workspaceId ?? DEFAULT_WORKSPACE_ID;

/**
 * The open Workspace's data as the Node serves it, and how a page sends a
 * message or stops a turn. Before the Node's first answer, and for an id the
 * Node does not stand for, the data is the empty base.
 */
export const useLocalData = (route: Route | undefined) => {
  const source = useShellSource();
  const data = source?.dataOf(namedWorkspaceOf(route)) ?? EMPTY_DATA;
  return {
    data,
    send: (on: Route, text: string, options?: SendOptions) => {
      if (source?.send(on, text, options) === true) return;
      // Nothing on the Node takes the message: say so, so the composer keeps the text.
      options?.onOutcome?.({
        retry: () => {
          source?.send(on, text, options);
        },
        status: "failed",
        text: "This page is not connected to a Node that holds this conversation.",
      });
    },
    ...(source?.attachments === undefined
      ? {}
      : { attachments: source.attachments }),
    ...(source?.queue === undefined ? {} : { queue: source.queue }),
    ...(source?.control === undefined ? {} : { control: source.control }),
    ...(source?.refresh === undefined ? {} : { reload: source.refresh }),
    ...(source === undefined ? {} : { stop: source.stop }),
  };
};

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

/**
 * Below desktop width, a right pane opened on purpose (a command, a link
 * that names a panel tab, a chat's file link) shows the panel's sheet; a
 * maximized right dock already fills the centre.
 */
export const usePanelReveal = ({
  dock,
  mode,
  overlay,
}: {
  readonly dock: Pick<DockApi, "layout" | "opened">;
  readonly mode: FrameMode;
  readonly overlay: ReturnType<typeof useOverlay>;
}) => {
  const reveal = useEffectEvent(() => {
    const { layout, opened } = dock;
    if (mode === "desktop" || layout.maximized === "right") return;
    if (opened === undefined) return;
    if (layout.right.panes.includes(opened.pane))
      overlay.setOverlay("panel-drawer");
    else if (overlay.overlay === "panel-drawer") overlay.setOverlay(undefined);
  });
  const seq = dock.opened?.seq;
  useLayoutEffect(() => {
    if (seq !== undefined) reveal();
  }, [seq]);
};

/**
 * Gives each layer that covers the page a history entry while open
 * (`useBackCloses`), so Back closes it: on a phone the sidebar drawer and
 * the bottom dock's sheet, and below desktop width the right panel's
 * drawer, a modal sheet there. A pane beside the page (the desktop docks,
 * the tablet sidebar and bottom dock) takes none, so Back on a wide window
 * moves the page and never folds a panel.
 */
const useMobileBottomDock = (open: boolean, onClose: () => void) => {
  const close = useEffectEvent(onClose);
  useLayoutEffect(() => {
    if (!open) return;
    const node = document.querySelector<HTMLElement>("#preview-bottom");
    if (node === null) return;
    if (isVisible(node) && !node.contains(document.activeElement))
      tabStops(node)[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || activeLayer() !== node)
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        document.querySelector<HTMLElement>("#preview-topbar")?.focus();
      } else if (event.key === "Tab") {
        const stops = tabStops(node);
        if (event.target !== (event.shiftKey ? stops[0] : stops.at(-1))) return;
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
};

export const useLayerHistory = ({
  dock,
  mode,
  overlay,
  toggles,
}: {
  readonly dock: Pick<DockApi, "setCollapsed">;
  readonly mode: FrameMode;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly toggles: ReturnType<typeof togglesOf>;
}) => {
  const { setOverlay } = overlay;
  const shut = () => {
    setOverlay(undefined);
  };
  // Hide folds the dock and left the drawer's overlay set, which reopened the drawer once anything unfolded the dock (a panel tab the address names).
  const stale = overlay.overlay === "panel-drawer" && !toggles.panelOpen;
  useEffect(() => {
    if (stale) setOverlay(undefined);
  }, [setOverlay, stale]);
  const closeBottom = () => {
    dock.setCollapsed("bottom", true);
  };
  useBackCloses(mode === "mobile" && toggles.railOpen, shut);
  useBackCloses(mode !== "desktop" && toggles.panelOpen, shut);
  useBackCloses(mode === "mobile" && toggles.bottomOpen, closeBottom);
  useMobileBottomDock(mode === "mobile" && toggles.bottomOpen, closeBottom);
};

const pressOf = (event: KeyboardEvent) => ({
  altKey: event.altKey,
  at: event.timeStamp,
  ctrlKey: event.ctrlKey,
  inTextField: isTextField(event.target),
  key: event.key,
  metaKey: event.metaKey,
  shiftKey: event.shiftKey,
});

export const restoreFocus =
  (opener: { readonly current: HTMLElement | null }) => (event: Event) => {
    event.preventDefault();
    const active = document.activeElement;
    const dialog = event.target instanceof Node ? event.target : undefined;
    // Something outside the closing dialog took the focus, such as the page it opened: it keeps it.
    if (
      active !== null &&
      active !== document.body &&
      !(dialog?.contains(active) ?? false)
    )
      return;
    if (opener.current !== null && isVisible(opener.current))
      opener.current.focus();
    else document.querySelector<HTMLElement>("#preview-topbar")?.focus();
  };

type ShortcutCursor = {
  readonly nativeMenu: boolean;
  readonly onAction: (action: ShortcutAction) => void;
  state: KeyState;
  waiting?: ShortcutAction;
};

const resolveCapture = (event: KeyboardEvent, cursor: ShortcutCursor) => {
  const result = resolveKey(cursor.state, pressOf(event), FRAME_KEYS);
  cursor.state = result.state;
  if (!result.handled) return;
  if (result.exclusive === true) {
    event.preventDefault();
    event.stopPropagation();
    if (result.action !== undefined) cursor.onAction(result.action);
  } else cursor.waiting = result.action;
};

const LAYER_TOGGLES: ReadonlyMap<string, ReadonlySet<ShortcutAction>> = new Map(
  [
    [
      "preview-bottom",
      new Set<ShortcutAction>(["focus-terminal", "toggle-bottom"]),
    ],
    [
      "preview-panel",
      new Set<ShortcutAction>(["toggle-panel", "toggle-session"]),
    ],
    ["preview-rail", new Set<ShortcutAction>(["toggle-rail"])],
  ],
);

/** Frame shortcuts that still toggle an open drawer, mobile dock or launcher. */
export const layerAllowsAction = (
  layer: { readonly id: string; readonly isLauncher: boolean },
  action: ShortcutAction,
) =>
  (layer.isLauncher && action === "launcher") ||
  (LAYER_TOGGLES.get(layer.id)?.has(action) ?? false);

const resolveLayerToggle = (event: KeyboardEvent, layer: HTMLElement) => {
  const { action } = resolveKey({}, pressOf(event), FRAME_KEYS);
  return action !== undefined &&
    layerAllowsAction(
      { id: layer.id, isLauncher: layer.hasAttribute("data-launcher") },
      action,
    )
    ? action
    : undefined;
};

const captureShortcut = (event: KeyboardEvent, cursor: ShortcutCursor) => {
  cursor.waiting = undefined;
  const chord =
    (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
      ? event.key.toLowerCase()
      : undefined;
  const blocked =
    event.defaultPrevented ||
    event.isComposing ||
    event.key === "Process" ||
    event.getModifierState("AltGraph") ||
    (cursor.nativeMenu && (chord === "k" || chord === ","));
  const layer = activeLayer();
  if (!blocked && layer === undefined) {
    resolveCapture(event, cursor);
    return;
  }
  cursor.state = {};
  if (blocked || layer === undefined) return;
  const action = resolveLayerToggle(event, layer);
  if (action === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  cursor.onAction(action);
};

/** macOS Desktop alone builds a native menu bar with accelerators (`shell_menu.rs`). */
export const hasNativeMenuAccelerators = (
  hasMenuBinder: boolean,
  isMac: boolean,
) => hasMenuBinder && isMac;

/** Handle jumps before local keys and leave other shortcuts to the bubble phase. */
export const useShortcuts = (act: (action: ShortcutAction) => void) => {
  const onAction = useEffectEvent(act);
  const nativeMenu = hasNativeMenuAccelerators(
    useShellMenuBinder() !== undefined,
    isMacPlatform(),
  );
  useEffect(() => {
    const cursor: ShortcutCursor = { nativeMenu, onAction, state: {} };
    const onFocus = () => {
      if (activeLayer() !== undefined) cursor.state = {};
    };
    window.addEventListener("focusin", onFocus);
    const stop = onWindowKeys(
      (event) => {
        captureShortcut(event, cursor);
      },
      (event) => {
        const action = cursor.waiting;
        cursor.waiting = undefined;
        if (action === undefined || event.defaultPrevented) return;
        event.preventDefault();
        onAction(action);
      },
    );
    return () => {
      stop();
      window.removeEventListener("focusin", onFocus);
    };
  }, [nativeMenu]);
};
