"use client";

import { cn } from "@vllnt/ui";
import type { ReactNode } from "react";

import { useRailCustom } from "../customize";
import {
  DockArea,
  type DockId,
  type HomeRoutines,
  LiveTerminalPane,
  type PaneTarget,
  useDock,
} from "../dock";
import {
  COLUMN_PANES,
  dockProjectIdOf,
  layoutKeyOf,
  Pane,
  PaneGroupView,
  PaneHandle,
  panelOf,
  pathOf,
  type PreviewStore,
  railRouteOf,
  railTargetOf,
  readStored,
  type Route,
  sessionRouteOf,
  useDockSync,
  usePaneGroup,
  useShellStatus,
  writeStored,
} from "../frame";
import { previewGoalLinksOf, ProjectGoalsLine } from "../goals";
import { useNavigate } from "../navigation";
import { ProjectGithub } from "../project-github";
import { ProjectSettings } from "../project-settings";
import { Rail, RailActionsProvider } from "../rail";
import { LiveChangesPane, LivePullRequestPane, useReviewBook } from "../review";
import {
  newRoutinePathOf,
  routineHrefOf,
  routinesInProject,
} from "../routines";
import { SessionsGroups } from "../sessions-panel";
import { formatShortcut, newSessionKeysOf } from "../topbar";
import { UsageOf } from "../usage-slot";

import { useRailAgents } from "./rail-agents";
import { useRailNewProject } from "./rail-new-project";
import { usageLevelOf } from "./usage-level";
import { useIsDesktopApp, useIsMac, workspaceIdOf } from "./use-frame";

import { groupSessions } from "..";

export const RAIL_ID = "preview-rail";
export const PANEL_ID = "preview-panel";
export const CENTRE_ID = "preview-centre";

/** The rail's per-viewer UI state (which Projects are open) lives in the frame's browser storage. */
const RAIL_STORAGE = { read: readStored, write: writeStored };

/** The rail, wired to the routes: rows are links, the search field opens the launcher. */
export const RailRegion = ({ store }: { readonly store: PreviewStore }) => {
  const navigate = useNavigate();
  const isMac = useIsMac();
  const desktop = useIsDesktopApp();
  const { data, route } = store;
  // A first read that failed leaves no Projects to count: the rail says "—", never "0".
  const failed = useShellStatus() === "failed";
  const agents = useRailAgents(store);
  const newProject = useRailNewProject(store);
  const custom = useRailCustom((path) => {
    navigate(path);
  });
  const workspaceId = workspaceIdOf(route, data);
  const assistantId = data.assistant?.id;
  const hrefOf = (target: Parameters<typeof railRouteOf>[1]) =>
    pathOf(railRouteOf(workspaceId, target, assistantId));
  return (
    <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-rail-bg))]">
      <div className="min-h-0 flex-1">
        <RailActionsProvider
          actions={{
            ...agents.actions,
            // The frame's data owns the count: live data without an Inbox shows no badge.
            ...(data.inboxUnread === undefined
              ? {}
              : { inboxUnread: data.inboxUnread }),
            isMac,
            newSessionHint: formatShortcut(newSessionKeysOf(desktop), isMac),
            onNewSession: () => {
              store.openLauncher("pick-project");
            },
            storage: RAIL_STORAGE,
          }}
        >
          <Rail
            active={railTargetOf(route, assistantId)}
            agents={data.agents}
            assistant={data.assistant}
            hrefOf={hrefOf}
            isMac={isMac}
            onNavigate={(target) => {
              navigate(hrefOf(target));
            }}
            onNewProject={newProject.handleOpen}
            onSearch={() => {
              store.openLauncher();
            }}
            orgSections={custom.orgSections}
            {...(data.more === undefined ? {} : { more: data.more })}
            {...(failed ? {} : { projects: data.projects })}
            routines={data.routines}
            widgets={custom.widgets}
          />
        </RailActionsProvider>
      </div>
      {agents.dialogs}
      {newProject.sheet}
    </div>
  );
};

/** Where a Session opens inside the open page's Workspace; none for a Session the page does not hold. */
const sessionHrefOf = (store: PreviewStore, sessionId: string) => {
  const next = sessionRouteOf(store.data, store.route, sessionId);
  return next === undefined ? undefined : pathOf(next);
};

/** The Sessions at the top of the right dock's Home: the open Project's, or the open Agent's. */
const DockSessions = ({ store }: { readonly store: PreviewStore }) => {
  const navigate = useNavigate();
  const panel = panelOf(store.data, store.route);
  const hrefOf = (sessionId: string) => sessionHrefOf(store, sessionId);
  return (
    <SessionsGroups
      executors={(store.data.pickerOptions?.executors ?? []).map(
        ({ glyph, label }) => ({ kind: glyph, label }),
      )}
      groups={groupSessions(panel.sessions)}
      onSelectSession={(sessionId) => {
        const href = hrefOf(sessionId);
        if (href !== undefined) navigate(href);
      }}
      sessionHrefOf={hrefOf}
      {...(panel.selectedSessionId === undefined
        ? {}
        : { selectedSessionId: panel.selectedSessionId })}
    />
  );
};

/**
 * The live Changes, Pull request and Terminal panes of the Session in view. The
 * Changes pane opens the file a chat link asked the dock to show.
 */
const livePanesOf = (dock: DockId, sessionId?: string, target?: PaneTarget) => {
  const session = sessionId === undefined ? {} : { sessionId };
  return {
    changes: (
      <LiveChangesPane
        dock={dock}
        {...session}
        {...(target?.pane === "changes" ? { reveal: target } : {})}
      />
    ),
    pullRequest: <LivePullRequestPane {...session} />,
    terminal: <LiveTerminalPane {...session} />,
  };
};

/**
 * Home's Routines: every one of the Project's (the Workspace's outside a
 * Project), each linked to its page; on a Project's page, "New Routine"
 * opens the form there. None while the Routines did not load.
 */
const homeRoutinesOf = (
  store: PreviewStore,
  projectId?: string,
): HomeRoutines | undefined => {
  const { more, routines } = store.data;
  if (routines === undefined) return undefined;
  const workspaceId = workspaceIdOf(store.route, store.data);
  const { route } = store;
  return {
    hrefOf: (routineId) => routineHrefOf(workspaceId, routineId, projectId),
    list: routinesInProject(routines, projectId),
    more:
      projectId === undefined
        ? more?.routines === true
        : (more?.routinesIn ?? []).includes(projectId),
    ...(route !== undefined && "projectId" in route
      ? { newHref: newRoutinePathOf(pathOf(onAutomation(route))) }
      : {}),
  };
};

/**
 * A Project's page with its Automation tab open, where its Routines live:
 * the store's route keeps the tab the page opened on, since switching tabs
 * replaces the address in place.
 */
const onAutomation = (route: Route): Route =>
  route.kind === "project" ? { ...route, view: "automation" } : route;

/** One dock with the frame's content for the Project panes (Home, GitHub and Settings) and Usage. */
export const FrameDock = ({
  className,
  dock,
  onOpenElsewhere,
  onSwitch,
  store,
}: {
  readonly className?: string;
  readonly dock: DockId;
  /** "+" showed a pane in the other dock: the drawer this dock sits in closes. */
  readonly onOpenElsewhere?: () => void;
  /** On a phone with both docks open, shows the other dock's sheet. */
  readonly onSwitch?: () => void;
  readonly store: PreviewStore;
}) => {
  const workspaceId = workspaceIdOf(store.route, store.data);
  const links = previewGoalLinksOf(workspaceId);
  const projectId = dockProjectIdOf(store.data, store.route);
  const { panelTools, projects } = store.data;
  const { target } = useDock();
  const live = useReviewBook() !== undefined;
  const sessionId =
    store.route !== undefined && "sessionId" in store.route
      ? store.route.sessionId
      : undefined;
  const project = projects.find(({ id }) => id === projectId);
  const usage = usageLevelOf(store.route);
  // Home reads the same data as the rail: the Project's Agents and Routines (the Workspace's outside a Project) and the goals board.
  const homeRoutines = homeRoutinesOf(store, projectId);
  return (
    <DockArea
      agentHref={links.agent}
      dock={dock}
      sessions={<DockSessions store={store} />}
      {...(project === undefined ? {} : { agents: project.agents ?? [] })}
      {...(className === undefined ? {} : { className })}
      {...(onOpenElsewhere === undefined ? {} : { onOpenElsewhere })}
      {...(onSwitch === undefined ? {} : { onSwitch })}
      {...(projectId === undefined
        ? {}
        : {
            github: (
              <ProjectGithub
                sessionHref={(sessionId) => sessionHrefOf(store, sessionId)}
                workspaceId={workspaceId}
              />
            ),
            goals: (
              <ProjectGoalsLine
                projectId={projectId}
                workspaceId={workspaceId}
              />
            ),
            settings: (
              <ProjectSettings
                projectId={projectId}
                projectName={project?.name ?? "Project"}
              />
            ),
          })}
      {...(homeRoutines === undefined ? {} : { routines: homeRoutines })}
      {...(panelTools === undefined ? {} : { tools: panelTools })}
      {...(live ? { toolPanes: livePanesOf(dock, sessionId, target) } : {})}
      {...(usage === undefined ? {} : { usage: <UsageOf level={usage} /> })}
    />
  );
};

/** On a phone, whether a dock's sheet hides behind the other one, and how to switch to it. */
export type SheetState = {
  readonly hidden: boolean;
  readonly onSwitch?: () => void;
};

/** The centre column's group, remembered per browser. */
export const useColumnGroup = () =>
  usePaneGroup(layoutKeyOf("column"), COLUMN_PANES, "height");

/**
 * The centre column: the page above the bottom dock, split by a draggable
 * divider. The dock decides whether the bottom pane shows (Mod+J, its fold
 * button); a drag past the floor folds the dock. A maximized bottom dock
 * fills the column.
 */
export const CentreColumn = ({
  bottomSheet,
  children,
  column,
  store,
}: {
  /** The bottom dock as a phone sheet. */
  readonly bottomSheet?: SheetState;
  readonly children: ReactNode;
  readonly column: ReturnType<typeof useColumnGroup>;
  readonly store: PreviewStore;
}) => {
  const dock = useDock();
  useDockSync({
    dockOpen: dock.isOpen("bottom"),
    enabled: dock.layout.maximized !== "bottom",
    group: column,
    id: "bottom",
    setDockOpen: (open) => {
      dock.setCollapsed("bottom", !open);
    },
  });
  if (dock.layout.maximized === "bottom")
    return <FrameDock dock="bottom" store={store} />;
  return (
    <PaneGroupView
      className="h-full"
      defaultLayout={{ bottom: 0, chat: 100 }}
      group={column}
      orientation="vertical"
    >
      <Pane group={column} id="chat">
        <main className="h-full min-h-0 overflow-hidden" id={CENTRE_ID}>
          {children}
        </main>
      </Pane>
      <PaneHandle label="Resize the bottom dock" orientation="horizontal" />
      <Pane group={column} id="bottom">
        <FrameDock
          className={cn(
            "border-t border-[oklch(var(--shell-divider))]",
            bottomSheet?.hidden === true && "max-md:hidden",
          )}
          dock="bottom"
          store={store}
          {...(bottomSheet?.onSwitch === undefined
            ? {}
            : { onSwitch: bottomSheet.onSwitch })}
        />
      </Pane>
    </PaneGroupView>
  );
};

const CARD =
  "h-full overflow-hidden border-y border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))]";

/**
 * The rounded card around the centre: its right side closes when no panel
 * follows it. `flat` (a phone) fills the window edge to edge with no inset
 * or border, in the same elements, so the page inside never mounts again
 * when the window crosses the phone breakpoint.
 */
export const CentreCard = ({
  children,
  closedLeft,
  closedRight,
  flat = false,
}: {
  readonly children: ReactNode;
  readonly closedLeft: boolean;
  readonly closedRight: boolean;
  readonly flat?: boolean;
}) => (
  <div
    className={cn(
      "h-full",
      !flat && "pb-[var(--shell-card-inset)]",
      !flat && closedLeft && "pl-[var(--shell-card-inset)]",
      !flat && closedRight && "pr-[var(--shell-card-inset)]",
    )}
  >
    <div
      className={cn(
        flat
          ? "h-full overflow-hidden bg-[oklch(var(--shell-canvas))]"
          : cn(
              CARD,
              "rounded-l-[var(--shell-card-radius)] border-l",
              closedRight && "rounded-r-[var(--shell-card-radius)] border-r",
            ),
      )}
    >
      {children}
    </div>
  </div>
);

/** The right end of the card: the right dock behind a hairline divider. */
export const PanelCard = ({ children }: { readonly children: ReactNode }) => (
  <div className="h-full pb-[var(--shell-card-inset)] pr-[var(--shell-card-inset)]">
    <div
      className={cn(
        CARD,
        "rounded-r-[var(--shell-card-radius)] border-l border-r border-l-[oklch(var(--shell-divider))]",
      )}
      id={PANEL_ID}
    >
      {children}
    </div>
  </div>
);
