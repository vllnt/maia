"use client";

import { useState } from "react";

import { useTheme } from "next-themes";

import { openCustomise } from "../customize";
import {
  panelOf,
  pathOf,
  type PreviewStore,
  sessionRouteOf,
  type ShortcutAction,
} from "../frame";
import { inboxPath } from "../inbox";
import {
  type LauncherItem,
  launcherItemsOf,
  type LauncherMode,
  type LauncherTarget,
  projectPickItemsOf,
  pushRecent,
} from "../launcher";
import { useNavigate } from "../navigation";
import { type NodeSwitchView, useNodeSwitch } from "../node-switch";
import { type CommandId, isTool, type Tool, TOOL_PANES } from "../topbar";

import { CENTRE_ID, RAIL_ID } from "./regions";
import { useCommandRunner } from "./top-row";
import {
  type togglesOf,
  type useOverlay,
  useShortcuts,
  workspaceIdOf,
} from "./use-frame";

/** Whether the launcher is open, in which mode, and the recent picks. */
export const useLauncher = () => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<LauncherMode>("all");
  const [recents, setRecents] = useState<readonly string[]>([]);
  return {
    mode,
    open,
    openLauncher: (next: LauncherMode = "all") => {
      setMode(next);
      setOpen(true);
    },
    recents,
    remember: (id: string) => {
      setRecents((before) => pushRecent(before, id));
    },
    setOpen,
  };
};

/** Moves focus to the first control of a region, for the `G` jumps. */
const focusIn = (
  id: string,
  selector = "a[href], button, textarea, [tabindex='0']",
) => {
  const target = document.querySelector(`#${id} :is(${selector})`);
  if (target instanceof HTMLElement) target.focus();
};

type FrameParts = {
  readonly launcher: ReturnType<typeof useLauncher>;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly store: Pick<PreviewStore, "data" | "route">;
  readonly toggles: ReturnType<typeof togglesOf>;
};

/** The next Session that needs the person, among the panel's. */
const needsYouRoute = ({ data, route }: FrameParts["store"]) => {
  const first = panelOf(data, route).sessions.find(
    ({ status }) => status === "needs-you",
  );
  return first === undefined
    ? undefined
    : sessionRouteOf(data, route, first.id);
};

/** Opens the next Session that needs the person, if any. */
const goToNeedsYou = (
  store: FrameParts["store"],
  go: (path: string) => void,
) => {
  const next = needsYouRoute(store);
  if (next !== undefined) go(pathOf(next));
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

/** Mod+K closes an open launcher and opens a closed one. */
const flipLauncher = (launcher: FrameParts["launcher"]) => {
  if (launcher.open) launcher.setOpen(false);
  else launcher.openLauncher();
};

type Jump = Extract<ShortcutAction, `go-${string}`>;
type Toggle = Extract<ShortcutAction, `toggle-${string}`>;
type Opener = Exclude<ShortcutAction, Jump | Toggle | Tool>;

type FocusJump = Extract<Jump, "go-composer" | "go-projects" | "go-sessions">;
const FOCUS_JUMPS: ReadonlySet<Jump> = new Set<FocusJump>([
  "go-composer",
  "go-projects",
  "go-sessions",
]);
const isFocusJump = (jump: Jump): jump is FocusJump => FOCUS_JUMPS.has(jump);

/** The `G` jumps that move focus to a region of the frame. */
const runFocusJump = (jump: FocusJump) => {
  switch (jump) {
    case "go-composer":
      focusIn(CENTRE_ID, "textarea");
      return;
    case "go-projects":
      focusIn(RAIL_ID);
      return;
    case "go-sessions":
      // The Sessions under the Projects in the rail.
      focusIn(RAIL_ID, "[data-rail-session] [data-rail-row]");
  }
};

/** The `G` jumps that open a page, or what needs the person. */
const runPageJump = (
  jump: Exclude<Jump, FocusJump>,
  store: FrameParts["store"],
  go: (path: string) => void,
) => {
  const workspaceId = workspaceIdOf(store.route, store.data);
  switch (jump) {
    case "go-agents":
      go(pathOf({ kind: "agents", workspaceId }));
      return;
    case "go-goals":
      go(pathOf({ kind: "goals", workspaceId }));
      return;
    case "go-inbox":
      go(inboxPath(workspaceId));
      return;
    case "go-needs-you":
      goToNeedsYou(store, go);
      return;
    case "go-personal":
      goToPersonal(store, go);
      return;
    case "go-routines":
      go(pathOf({ kind: "routines", workspaceId }));
  }
};

/** The `G` jumps: focus a region, or open a page. */
const runJump = (
  jump: Jump,
  store: FrameParts["store"],
  go: (path: string) => void,
) => {
  if (isFocusJump(jump)) runFocusJump(jump);
  else runPageJump(jump, store, go);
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

/** The shortcuts that open the launcher, a New Session or the shortcut sheet. */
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
      flipLauncher(launcher);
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
  switch (toggle) {
    case "toggle-bottom":
      toggles.toggleBottom();
      return;
    case "toggle-maximize":
      toggles.toggleMaximize();
      return;
    case "toggle-panel":
      toggles.togglePanel();
      return;
    case "toggle-rail":
      toggles.toggleRail();
      return;
    case "toggle-session":
      toggles.toggleSession();
  }
};

const isJump = (action: ShortcutAction): action is Jump =>
  action.startsWith("go-");
const isToggle = (action: ShortcutAction): action is Toggle =>
  action.startsWith("toggle-");

/** Runs one global shortcut in this frame. */
const runShortcut = (
  action: ShortcutAction,
  parts: FrameParts,
  go: (path: string) => void,
) => {
  if (isTool(action)) parts.toggles.openTool(TOOL_PANES[action]);
  else if (isToggle(action)) runToggle(action, parts.toggles);
  else if (isJump(action)) runJump(action, parts.store, go);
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

/** The frame's command runner, wired to its panes, its shortcuts and its About dialog. */
const useFrameCommands = (
  { overlay, store, toggles }: FrameParts & { readonly store: PreviewStore },
  onShortcut: (action: ShortcutAction) => void,
) =>
  useCommandRunner({
    onAbout: () => {
      overlay.setOverlay("about");
    },
    onShortcut,
    shown: {
      bottom: toggles.bottomOpen,
      panel: toggles.panelOpen,
      rail: toggles.railOpen,
    },
    store,
  });

/**
 * The launcher's items and what a pick does, and the global shortcuts.
 * Every navigation goes through the router, so the URL stays the truth.
 */
export const useFrameActions = (
  parts: FrameParts & { readonly store: PreviewStore },
) => {
  const navigate = useNavigate();
  const toggleTheme = useToggleTheme();
  const openOnNode = openOnNodeOf(useNodeSwitch());
  const { launcher, store } = parts;
  const workspaceId = workspaceIdOf(store.route, store.data);
  const go = (path: string) => {
    navigate(path);
  };
  const handleShortcut = (action: ShortcutAction) => {
    runShortcut(action, parts, go);
  };
  useShortcuts(handleShortcut);
  const runCommand = useFrameCommands(parts, handleShortcut);
  const context = { ...parts, go, openOnNode, runCommand, toggleTheme };
  return {
    go,
    handlePick: (item: LauncherItem) => {
      pickItem(item, { ...context, workspaceId });
    },
    handleShortcut,
    launcherItems: launcherItemsFor(launcher.mode, store.data, workspaceId),
    runCommand,
  };
};
