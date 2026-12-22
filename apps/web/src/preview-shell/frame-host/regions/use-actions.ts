"use client";

import { useRef, useState } from "react";

import { useTheme } from "next-themes";

import { openCustomise } from "../../customize";
import { afterPaint } from "../../dock";
import {
  panelOf,
  pathOf,
  type PreviewStore,
  sessionRouteOf,
  type ShortcutAction,
  tabStops,
} from "../../frame";
import { inboxPath } from "../../inbox";
import {
  type LauncherItem,
  launcherItemsOf,
  type LauncherMode,
  type LauncherTarget,
  projectPickItemsOf,
  pushRecent,
  useLauncherOpen,
} from "../../launcher";
import { useNavigate } from "../../navigation";
import { type NodeSwitchView, useNodeSwitch } from "../../node-switch";
import { type CommandId, isTool, type Tool, TOOL_PANES } from "../../topbar";
import { useCommandRunner } from "../use-frame";
import {
  type togglesOf,
  type useOverlay,
  useShortcuts,
  workspaceIdOf,
} from "../use-frame";

import { CENTRE_ID, PANEL_ID, RAIL_ID } from "./regions";

/**
 * Whether the launcher is open, in which mode, and the recent picks; one
 * the live shell hands over opens as a person left it (`useLauncherOpen`).
 */
export const useLauncher = () => {
  const { note, offer, open, setOpen } = useLauncherOpen();
  const returnFocus = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<LauncherMode>(offer?.mode ?? "all");
  const [recents, setRecents] = useState<readonly string[]>([]);
  return {
    mode,
    open,
    openLauncher: (next: LauncherMode = "all") => {
      if (!open && document.activeElement instanceof HTMLElement)
        returnFocus.current = document.activeElement;
      note(next);
      setMode(next);
      setOpen(true);
    },
    recents,
    remember: (id: string) => {
      setRecents((before) => pushRecent(before, id));
    },
    returnFocus,
    setOpen,
  };
};

/** Moves focus to the first control of a region, for the `G` jumps. */
const focusIn = (id: string, selector: string) => {
  const region = document.querySelector<HTMLElement>(`#${id}`);
  if (region === null) return;
  const stops = tabStops(region);
  (stops.find((node) => node.matches(selector)) ?? stops[0])?.focus();
};

const IDS = ["preview-topbar", RAIL_ID, CENTRE_ID, PANEL_ID, "preview-bottom"];

const cycleRegion = (direction: number) => {
  const regions = IDS.flatMap((id) => {
    const region = document.querySelector<HTMLElement>(`#${id}`);
    const first = region && tabStops(region)[0];
    return first ? [{ first, region }] : [];
  });
  const index = regions.findIndex(({ region }) =>
    region?.contains(document.activeElement),
  );
  const next = index < 0 && direction < 0 ? -1 : index + direction;
  regions[(next + regions.length) % regions.length]?.first.focus();
};

type FrameParts = {
  readonly launcher: ReturnType<typeof useLauncher>;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly store: Pick<PreviewStore, "data" | "route">;
  readonly toggles: ReturnType<typeof togglesOf>;
};

/** Opens the next Session that needs the person, among the panel's. */
const goToNeedsYou = (
  { data, route }: FrameParts["store"],
  go: (path: string) => void,
) => {
  const first = panelOf(data, route).sessions.find(
    ({ status }) => status === "needs-you",
  );
  const next = first && sessionRouteOf(data, route, first.id);
  if (next) go(pathOf(next));
};

/** Opens the person's Personal Workspace, when they have one. */
const goToPersonal = (
  { data }: FrameParts["store"],
  go: (path: string) => void,
) => {
  const personal = data.workspaces?.find(({ kind }) => kind === "personal");
  if (personal !== undefined)
    go(pathOf({ kind: "workspace", workspaceId: personal.id }));
};

/**
 * Mod+Shift+O presses the Session header's Open in editor, so the shortcut
 * opens the editor picked last and shows a refusal where the button does;
 * nothing where the page shows no Session.
 */
const pressOpenInEditor = () => {
  const button = document.querySelector(`#${CENTRE_ID} [data-open-in-editor]`);
  if (button instanceof HTMLElement) button.click();
};

type Jump = Extract<ShortcutAction, `go-${string}`>;
type Toggle = Extract<ShortcutAction, `toggle-${string}`>;
type HostAction = "focus-terminal" | "settings";
type Opener = Exclude<ShortcutAction, HostAction | Jump | Toggle | Tool>;

const ROUTE_JUMPS = new Map<Jump, "agents" | "goals" | "routines">([
  ["go-agents", "agents"],
  ["go-goals", "goals"],
  ["go-routines", "routines"],
]);

type RegionJump =
  | "go-composer"
  | "go-next-region"
  | "go-previous-region"
  | "go-projects"
  | "go-sessions";

const runRegionJump = (jump: RegionJump, toggles: FrameParts["toggles"]) => {
  switch (jump) {
    case "go-composer":
      focusIn(CENTRE_ID, "textarea");
      return;
    case "go-next-region":
      cycleRegion(1);
      return;
    case "go-previous-region":
      cycleRegion(-1);
      return;
    case "go-projects":
      if (!toggles.railOpen) toggles.toggleRail();
      afterPaint(() => {
        focusIn(RAIL_ID, '[data-rail-project] [aria-level="1"]');
      });
      return;
    case "go-sessions":
      if (!toggles.panelOpen) toggles.togglePanel();
      afterPaint(() => {
        focusIn(PANEL_ID, '[role="tab"][aria-selected="true"]');
      });
  }
};

const runJump = (
  jump: Jump,
  { store, toggles }: FrameParts,
  go: (path: string) => void,
) => {
  const workspaceId = workspaceIdOf(store.route, store.data);
  const routeKind = ROUTE_JUMPS.get(jump);
  if (routeKind !== undefined) {
    go(pathOf({ kind: routeKind, workspaceId }));
    return;
  }
  if (jump === "go-inbox") {
    go(inboxPath(workspaceId));
    return;
  }
  if (jump === "go-needs-you") goToNeedsYou(store, go);
  else if (jump === "go-personal") goToPersonal(store, go);
  else runRegionJump(jump as RegionJump, toggles);
};

/**
 * `N` inside a Project opens its New Session page at once; outside one, and
 * with `Shift N` anywhere, the Project dialog asks where.
 */
const newSessionIn = (
  { launcher, store }: Pick<FrameParts, "launcher" | "store">,
  go: (path: string) => void,
) => {
  const { route } = store;
  if (route === undefined || !("projectId" in route)) {
    launcher.openLauncher("pick-project");
    return;
  }
  const { projectId, workspaceId } = route;
  go(pathOf({ kind: "new-session", projectId, workspaceId }));
};

const runOpener = (
  opener: Opener,
  parts: Pick<FrameParts, "launcher" | "overlay" | "store">,
  go: (path: string) => void,
) => {
  const { launcher, overlay } = parts;
  switch (opener) {
    case "open-in-editor":
      pressOpenInEditor();
      return;
    case "launcher":
      if (launcher.open) launcher.setOpen(false);
      else launcher.openLauncher();
      return;
    case "new-session":
      newSessionIn(parts, go);
      return;
    case "new-session-pick":
      launcher.openLauncher("pick-project");
      return;
    case "shortcuts":
      overlay.setOverlay("shortcuts");
  }
};

const runToggle = (toggle: Toggle, toggles: FrameParts["toggles"]) => {
  new Map<Toggle, () => void>([
    ["toggle-bottom", toggles.toggleBottom],
    ["toggle-maximize", toggles.toggleMaximize],
    ["toggle-panel", toggles.togglePanel],
    ["toggle-rail", toggles.toggleRail],
    ["toggle-session", toggles.toggleSession],
  ]).get(toggle)?.();
};

const isJump = (action: ShortcutAction): action is Jump =>
  action.startsWith("go-");
const isToggle = (action: ShortcutAction): action is Toggle =>
  action.startsWith("toggle-");

/** Runs one global shortcut in this frame. */
const runShortcut = (
  action: Exclude<ShortcutAction, HostAction>,
  parts: FrameParts,
  go: (path: string) => void,
) => {
  if (isTool(action)) parts.toggles.openTool(TOOL_PANES[action]);
  else if (isToggle(action)) runToggle(action, parts.toggles);
  else if (isJump(action)) runJump(action, parts, go);
  else runOpener(action, parts, go);
};

type PickContext = FrameParts & {
  readonly go: (path: string) => void;
  /** Opens another Node of the host; nothing where the host reaches one Node. */
  readonly openOnNode: (nodeKey: string, sessionId?: string) => void;
  /** The frame's command runner (`useCommandRunner`). */
  readonly runCommand: (id: CommandId) => void;
  readonly toggleTheme: () => void;
  readonly workspaceId: string;
};

/** What a launcher item's target does. */
const runTarget = (target: LauncherTarget, context: PickContext) => {
  const { go, launcher, toggleTheme } = context;
  switch (target.kind) {
    case "command":
      context.runCommand(target.command);
      return;
    case "customise":
      openCustomise();
      return;
    case "go":
      go(pathOf(target.route));
      return;
    case "open-on-node":
      context.openOnNode(target.nodeKey, target.sessionId);
      return;
    case "pick-project":
      launcher.openLauncher("pick-project");
      return;
    case "toggle-theme":
      toggleTheme();
  }
};

/** What picking a launcher item does: the launcher closes and remembers it (not another Node's row, which this page's launcher never lists again), then its target runs. */
const pickItem = (item: LauncherItem, context: PickContext) => {
  if (item.target.kind !== "open-on-node") context.launcher.remember(item.id);
  context.launcher.setOpen(false);
  runTarget(item.target, context);
};

/** Opens another Node of the host, at a Session when named; nothing where the host reaches one Node. */
const openOnNodeOf =
  (nodes: NodeSwitchView | undefined) =>
  (nodeKey: string, sessionId?: string) => {
    nodes?.onSelect(
      nodeKey,
      sessionId === undefined ? "workspace" : { sessionId },
    );
  };

/** Flips the theme between light and dark. */
const useToggleTheme = () => {
  const { resolvedTheme, setTheme } = useTheme();
  return () => {
    setTheme(resolvedTheme === "light" ? "dark" : "light");
  };
};

/** The launcher's rows: each Project to start a Session in, or everything. */
const launcherItemsFor = (
  mode: LauncherMode,
  data: PreviewStore["data"],
  workspaceId: string,
) =>
  mode === "pick-project"
    ? projectPickItemsOf(data, workspaceId)
    : launcherItemsOf(data, workspaceId);

type FrameActionsParts = FrameParts & { readonly store: PreviewStore };

const isHostAction = (action: ShortcutAction): action is HostAction =>
  action === "settings" || action === "focus-terminal";

const useHostCommands = (
  parts: FrameActionsParts,
  go: (path: string) => void,
) => {
  const runCommand = useCommandRunner({
    focusTerminal: parts.toggles.focusTerminal,
    onAbout: () => {
      parts.overlay.setOverlay("about");
    },
    onShortcut: (action) => {
      if (!isHostAction(action)) runShortcut(action, parts, go);
    },
    store: parts.store,
  });
  const handleShortcut = (action: ShortcutAction) => {
    if (isHostAction(action)) runCommand(action);
    else runShortcut(action, parts, go);
  };
  useShortcuts(handleShortcut);
  return { handleShortcut, runCommand };
};

export const useFrameActions = (parts: FrameActionsParts) => {
  const go = useNavigate();
  const toggleTheme = useToggleTheme();
  const openOnNode = openOnNodeOf(useNodeSwitch());
  const { launcher, store } = parts;
  const workspaceId = workspaceIdOf(store.route, store.data);
  const { handleShortcut, runCommand } = useHostCommands(parts, go);
  const context = {
    ...parts,
    go,
    openOnNode,
    runCommand,
    toggleTheme,
    workspaceId,
  };
  return {
    go,
    handlePick: (item: LauncherItem) => {
      pickItem(item, context);
    },
    handleShortcut,
    launcherItems: launcherItemsFor(launcher.mode, store.data, workspaceId),
    runCommand,
  };
};
