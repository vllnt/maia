"use client";

import { useEffect, useRef } from "react";

import {
  crumbLabelsOf,
  isShortcutAction,
  pathOf,
  type PreviewStore,
  type ProjectView,
  type Route,
  type ShellStatus,
  type ShortcutAction,
  useShellChannel,
  useShellCheckout,
  useShellMenuBinder,
  useShellSource,
  useShellStatus,
  useShellUnconfirmedSignOut,
} from "../frame";
import { type InboxItem, inboxItemsOf, inboxPath } from "../inbox";
import { useHistorySteps, useNavigate } from "../navigation";
import { principalOf, type Roster, rosterOf } from "../people";
import { newRoutinePathOf } from "../routines";
import {
  type CommandId,
  isCommandId,
  nativeMenusOf,
  notificationsOf,
  type PanesShown,
  settingsHref,
  TopBar,
  type TopBarData,
} from "../topbar";

import { useIsMac, workspaceIdOf } from "./use-frame";

/** Where "New goal" opens: the Workspace goals with the new-goal line focused. */
export const newGoalPathOf = (workspaceId: string) =>
  `${pathOf({ kind: "goals", workspaceId })}?new=1`;

/** The commands a page answers: "New goal", "New Agent" and "New Routine" open their list ("New Routine" with its form open), "Settings…" the settings. */
const PAGE_OF: ReadonlyMap<CommandId, (workspaceId: string) => string> =
  new Map<CommandId, (workspaceId: string) => string>([
    ["new-agent", (workspaceId) => pathOf({ kind: "agents", workspaceId })],
    ["new-goal", newGoalPathOf],
    [
      "new-routine",
      (workspaceId) =>
        newRoutinePathOf(pathOf({ kind: "routines", workspaceId })),
    ],
    ["settings", () => settingsHref()],
  ]);

/** The right panel tab each View menu command shows on a Project's page. */
const TAB_VIEWS: ReadonlyMap<CommandId, ProjectView> = new Map([
  ["tab-automation", "automation"],
  ["tab-home", "home"],
  ["tab-settings", "settings"],
]);

/**
 * The page a menu command opens, or nothing for a command that is not a
 * page. The Home, Automation and Settings tabs apply inside a Project, and "New
 * Routine" from a Project's page opens the form on that page, its Project
 * picked.
 */
export const commandPathOf = (
  id: CommandId,
  route: Route | undefined,
  workspaceId: string,
) => {
  const view = TAB_VIEWS.get(id);
  if (view !== undefined && route?.kind === "project")
    return pathOf({ ...route, view });
  if (id === "new-routine" && route !== undefined && "projectId" in route)
    return newRoutinePathOf(pathOf(route));
  return PAGE_OF.get(id)?.(workspaceId);
};

/**
 * The short title the bar shows below `md`: the deepest name under the
 * Workspace. Empty on a Workspace page, where the switcher beside it already
 * names the Workspace.
 */
export const titleOf = (labels: ReturnType<typeof crumbLabelsOf>) =>
  labels.session ?? labels.agent ?? labels.routine ?? labels.project ?? "";

type CommandParts = {
  readonly navigate: (href: string) => void;
  /** Opens About Maia, a dialog of the frame. */
  readonly onAbout: () => void;
  readonly onShortcut: (action: ShortcutAction) => void;
  readonly shown: PanesShown;
  readonly steps: ReturnType<typeof useHistorySteps>;
  readonly store: PreviewStore;
};

type Run = (parts: CommandParts) => void;

/** The commands the frame answers with the router, the launcher, the panes or a dialog. */
const HOST_COMMANDS: ReadonlyMap<CommandId, Run> = new Map<CommandId, Run>([
  [
    "about",
    ({ onAbout }) => {
      onAbout();
    },
  ],
  [
    "focus-terminal",
    ({ onShortcut, shown }) => {
      // The terminal lives in the bottom panel, so showing the panel focuses it.
      if (!shown.bottom) onShortcut("toggle-bottom");
    },
  ],
  [
    "go-back",
    ({ steps }) => {
      steps.back();
    },
  ],
  [
    "go-forward",
    ({ steps }) => {
      steps.forward();
    },
  ],
  [
    "new-loose-session",
    ({ store }) => {
      store.openLauncher("pick-project");
    },
  ],
]);

/** Whether the frame answers `id` on `route`: a page, a frame shortcut, or one of its own commands. */
export const answersCommand = (
  id: CommandId,
  route: Route | undefined,
  workspaceId: string,
) =>
  commandPathOf(id, route, workspaceId) !== undefined ||
  isShortcutAction(id) ||
  HOST_COMMANDS.has(id);

/** Runs a table command: a page, a frame shortcut, or one of the frame's own commands. */
const runCommand = (id: CommandId, parts: CommandParts) => {
  const { navigate, onShortcut, store } = parts;
  const path = commandPathOf(
    id,
    store.route,
    workspaceIdOf(store.route, store.data),
  );
  if (path !== undefined) navigate(path);
  else if (isShortcutAction(id)) onShortcut(id);
  else HOST_COMMANDS.get(id)?.(parts);
};

/** The bell's rows: a Workspace's open Inbox items (the Sessions that wait on the person), named from its roster. */
export const bellRowsOf = (
  workspaceId: string,
  items: readonly InboxItem[],
  roster: Roster = rosterOf(workspaceId),
) =>
  notificationsOf(items, {
    href: inboxPath(workspaceId),
    nameOf: (actorId) => principalOf(roster, actorId)?.name ?? actorId,
    now: new Date(0).toISOString(),
  });

/** The Sessions the bar's data lists: the Node's newest, at most five. */
const RECENT = 5;

/** How the Node's link stands: whether the page checks its sign-in again, and whether the Node's last read failed after it answered. */
type Link = { readonly reconnecting: boolean; readonly unreachable: boolean };

/** The dot of the Node's link: reconnecting while the page checks its sign-in again, else whether the Node answered its last read. */
const nodeStateOf = (status: ShellStatus, link: Link) => {
  if (link.reconnecting) return "reconnecting";
  return status === "ready" && !link.unreachable ? "connected" : "offline";
};

/** What the top bar shows besides the bell: the Node's link, the operator and their recent Sessions. */
const barOf = (
  store: PreviewStore,
  status: ShellStatus,
  link: Link,
): Omit<TopBarData, "notifications" | "usage"> => ({
  node: {
    name:
      store.data.workspaces?.find(({ id }) => id === store.data.workspaceId)
        ?.name ?? "Workspace",
    state: nodeStateOf(status, link),
  },
  recentSessions: store.data.projects
    .flatMap((project) =>
      project.sessions.map((session) => ({
        href: pathOf({
          kind: "session",
          projectId: project.id,
          sessionId: session.id,
          workspaceId: workspaceIdOf(store.route, store.data),
        }),
        id: session.id,
        title: session.title,
      })),
    )
    .slice(0, RECENT),
  user: { handle: "operator", name: "You" },
});

/**
 * Binds a shell's native menu bar to the table's commands and runs each
 * picked command through `run`, the runner the launcher and the top bar
 * share; nothing in a browser. A later page binds again.
 */
const useNativeMenu = (run: (id: CommandId) => void) => {
  const bind = useShellMenuBinder();
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    bind?.(nativeMenusOf(), (id) => {
      if (isCommandId(id)) latest.current(id);
    });
  }, [bind]);
};

/**
 * The frame's one command runner: the launcher's command rows, the top
 * bar's and a shell's native menus all run a table command through it, so
 * a command does the same thing wherever a person picks it.
 */
export const useCommandRunner = (
  parts: Pick<CommandParts, "onAbout" | "onShortcut" | "shown" | "store">,
) => {
  const navigate = useNavigate();
  const steps = useHistorySteps();
  const run = (id: CommandId) => {
    runCommand(id, { ...parts, navigate, steps });
  };
  useNativeMenu(run);
  return run;
};

/**
 * The full-width bar above the sidebar and the panes: the top bar
 * builder's `TopBar`, wired to the routes and the frame's command runner.
 * The Workspace switcher and the Inbox bell live in it.
 */
export const TopRow = ({
  run,
  shown,
  store,
}: {
  /** The frame's command runner (`useCommandRunner`). */
  readonly run: (id: CommandId) => void;
  readonly shown: PanesShown;
  readonly store: PreviewStore;
}) => {
  const navigate = useNavigate();
  const status = useShellStatus();
  const source = useShellSource();
  const link = {
    reconnecting: source?.reconnecting === true,
    unreachable: source?.unreachable === true,
  };
  const unconfirmed = useShellUnconfirmedSignOut();
  const channel = useShellChannel();
  const checkout = useShellCheckout();
  return (
    <TopBar
      data={{
        ...barOf(store, status, link),
        ...(channel === "stable" ? {} : { channel }),
        ...(channel === "dev" && checkout !== undefined ? { checkout } : {}),
        ...(unconfirmed ? { revocation: "unconfirmed" } : {}),
        notifications: bellRowsOf(
          workspaceIdOf(store.route, store.data),
          inboxItemsOf(store.data, workspaceIdOf(store.route, store.data)),
        ),
        usage: store.data.usage,
      }}
      isMac={useIsMac()}
      onCommand={run}
      onSignOut={() => {
        navigate(settingsHref("account"));
      }}
      shown={shown}
      title={titleOf(crumbLabelsOf(store.data, store.route))}
      workspace={{
        currentId: workspaceIdOf(store.route, store.data),
        onSelect: (workspaceId) => {
          navigate(pathOf({ kind: "workspace", workspaceId }));
        },
        workspaces: store.data.workspaces ?? [],
      }}
    />
  );
};
