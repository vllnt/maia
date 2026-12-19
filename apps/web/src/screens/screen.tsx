"use client";

import { type ReactNode, Suspense, useEffect, useState } from "react";

import { useBoardLanes } from "../extensions";
import {
  CentreSkeleton,
  ChatView,
  ErrorPanel,
  GoalDrawer,
  LiveAgents,
  LiveAgentSettings,
  LiveGoals,
  LiveNewSession,
  LiveRoutine,
  LiveRoutines,
  NotFoundPanel,
  ProjectRoutinesRedirect,
} from "../preview-shell/frame-pages";
import { GoalPage } from "../preview-shell/goals";
import { inboxFilterOf, InboxView } from "../preview-shell/inbox";
import { shellSegmentsOf, useAddress } from "../preview-shell/navigation";
import {
  DEFAULT_SECTION,
  LinkButton,
  SETTINGS_HREF,
  SettingsFrame,
  type SettingsScreen,
} from "../preview-shell/settings";
import {
  LiveSectionView,
  MovedSection,
} from "../preview-shell/settings/sections";
import { EmptyState, ErrorState } from "../preview-shell/settings/states";
import { WorkspaceHome } from "../preview-shell/workspace-home";
import { MachineLive, MachinesLive } from "../shell-data/machines";
import { OnboardingLive } from "../shell-data/onboarding";
import { ShellSlot } from "../slots";

import { ScreenBoundary } from "./boundary";
import { nextShown, type Shown } from "./goal-backdrop";
import { documentTitleOf, type Screen, screenOf } from "./screen-of";

const HOME = "/preview";

/** An address under Settings that is not a section, inside the Settings frame. */
const SettingsMissing = () => (
  <EmptyState
    action={<LinkButton href={SETTINGS_HREF}>All settings</LinkButton>}
    title="There is no such section"
  >
    Pick a section from the list, or go back to all settings.
  </EmptyState>
);

/** The Settings frame's section pane: the page the address names. */
export const SettingsPage = ({ page }: { readonly page: SettingsScreen }) => {
  switch (page.kind) {
    case "default":
      return <LiveSectionView id={DEFAULT_SECTION} />;
    case "section":
      return <LiveSectionView id={page.id} />;
    case "machines":
      return <MachinesLive />;
    case "machine":
      return <MachineLive id={page.id} />;
    case "missing":
      return <SettingsMissing />;
    case "moved":
      return <MovedSection to={page.to} />;
  }
};

type Route = Extract<Screen, { readonly kind: "route" }>["route"];

/**
 * A Workspace's Tasks page, as an active extension's page view declares
 * it: the view's lanes, in its order. With no such view, the page does not
 * exist.
 */
export const BoardScreen = ({
  query,
  workspaceId,
}: {
  readonly query: URLSearchParams;
  readonly workspaceId: string;
}) => {
  const lanes = useBoardLanes();
  const project = query.get("project");
  return lanes === undefined ? (
    <NotFoundPanel homeHref={HOME} />
  ) : (
    <LiveGoals
      creating={query.get("new") === "1"}
      {...(project === null ? {} : { initialProject: project })}
      lanes={lanes}
      workspaceId={workspaceId}
    />
  );
};

/**
 * A task's page or drawer: without the Tasks page's declared view, it
 * does not exist either.
 */
const WithBoard = ({ children }: { readonly children: ReactNode }) =>
  useBoardLanes() === undefined ? <NotFoundPanel homeHref={HOME} /> : children;

type TaskAddress = {
  readonly goalId: string;
  readonly workspaceId: string;
};

/** One task's page, opened by its address. */
export const GoalScreen = ({ goalId, workspaceId }: TaskAddress) => (
  <WithBoard>
    <GoalPage goalId={goalId} workspaceId={workspaceId} />
  </WithBoard>
);

/** One task in the drawer over the page that opened it. */
export const TaskPanel = ({ goalId, workspaceId }: TaskAddress) => (
  <WithBoard>
    <ShellSlot id="panel.task" props={{ goalId, workspaceId }} />
  </WithBoard>
);

/** A Workspace's page; the query names a list's tab, filter or new line. */
const RouteScreen = ({
  query,
  route,
}: {
  readonly query: URLSearchParams;
  readonly route: Route;
}) => {
  switch (route.kind) {
    case "workspace":
      return <WorkspaceHome workspaceId={route.workspaceId} />;
    case "agents":
      return <LiveAgents workspaceId={route.workspaceId} />;
    case "new":
      return <LiveNewSession workspaceId={route.workspaceId} />;
    case "goals":
      return <BoardScreen query={query} workspaceId={route.workspaceId} />;
    case "goal":
      return (
        <GoalScreen goalId={route.goalId} workspaceId={route.workspaceId} />
      );
    case "inbox": {
      const filter = query.get("filter") ?? undefined;
      return (
        <InboxView
          initialFilter={inboxFilterOf(filter)}
          key={filter ?? "all"}
          workspaceId={route.workspaceId}
        />
      );
    }
    case "routines":
      return <LiveRoutines workspaceId={route.workspaceId} />;
    case "routine":
      return <LiveRoutine routineId={route.routineId} />;
    case "project-routine":
      return (
        <LiveRoutine
          projectId={route.projectId}
          routineId={route.routineId}
          workspaceId={route.workspaceId}
        />
      );
    case "project":
      return (
        <ChatView
          route={{
            kind: "project",
            projectId: route.projectId,
            view: "home",
            workspaceId: route.workspaceId,
          }}
        />
      );
    case "agent":
    case "loose-session":
    case "new-loose":
    case "new-session":
    case "session":
      return <ChatView route={route} />;
  }
};

const ScreenBody = ({
  query,
  screen,
}: {
  readonly query: URLSearchParams;
  readonly screen: Screen;
}): ReactNode => {
  switch (screen.kind) {
    case "opening":
      return <CentreSkeleton label="Opening your Workspace" />;
    case "onboarding":
      return <OnboardingLive />;
    case "not-found":
      return <NotFoundPanel homeHref={HOME} />;
    case "agent-settings":
      return (
        <LiveAgentSettings
          agentId={screen.agentId}
          workspaceId={screen.workspaceId}
        />
      );
    case "project-routines":
      return (
        <ProjectRoutinesRedirect
          projectId={screen.projectId}
          workspaceId={screen.workspaceId}
        />
      );
    case "settings":
      return <ShellSlot id="settings.page" props={{ page: screen.page }} />;
    case "route":
      return <RouteScreen query={query} route={screen.route} />;
  }
};

const splitAddress = (address: string) => {
  const [path = "", query = ""] = address.split("?");
  return { path, query: new URLSearchParams(query) };
};

/** A Settings page that failed to render: the list stays usable, and the person can retry. */
const settingsFailure = (retry: () => void) => (
  <ErrorState
    home={{ href: SETTINGS_HREF, label: "All settings" }}
    retry={retry}
    title="Couldn't load this section"
  >
    Something went wrong while showing it. Trying again may help.
  </ErrorState>
);

/** Any other screen that failed to render: the frame stays, the centre offers a retry. */
const centreFailure = (retry: () => void) => <ErrorPanel onRetry={retry} />;

/** One address's screen, inside its error boundary. */
export const AddressScreen = ({ address }: { readonly address: string }) => {
  const { path, query } = splitAddress(address);
  const screen = screenOf(shellSegmentsOf(path));
  const inSettings = screen.kind === "settings";
  const body = (
    <ScreenBoundary
      fallback={inSettings ? settingsFailure : centreFailure}
      key={path}
    >
      <ScreenBody query={query} screen={screen} />
    </ScreenBoundary>
  );
  return inSettings ? <SettingsFrame>{body}</SettingsFrame> : body;
};

/** Names the document after the screen in view, as each route's metadata did. */
const useDocumentTitle = (title: string) => {
  useEffect(() => {
    document.title = title;
  }, [title]);
};

const goalOf = (address: string) => {
  const screen = screenOf(shellSegmentsOf(splitAddress(address).path));
  return screen.kind === "route" && screen.route.kind === "goal"
    ? screen.route
    : undefined;
};

/** The address in view, and the page a goal's drawer keeps under it. */
const useShown = (address: string): Shown => {
  const [shown, setShown] = useState<Shown>({ address });
  if (shown.address === address) return shown;
  const next = nextShown(shown, address);
  setShown(next);
  return next;
};

const ShownScreen = () => {
  const address = useAddress();
  const shown = useShown(address);
  useDocumentTitle(
    documentTitleOf(screenOf(shellSegmentsOf(splitAddress(address).path))),
  );
  const goal = shown.backdrop === undefined ? undefined : goalOf(address);
  return (
    <>
      <AddressScreen address={shown.backdrop ?? address} />
      {goal === undefined ? null : (
        <GoalDrawer title="Task">
          <TaskPanel goalId={goal.goalId} workspaceId={goal.workspaceId} />
        </GoalDrawer>
      )}
    </>
  );
};

/**
 * The centre of every `/preview` address: one client route tree (D-378),
 * so the static export holds it in one HTML file and any host serves that
 * file for every `/preview/*` path. Reload and back/forward restore each
 * screen from the address.
 */
export const PreviewScreen = () => (
  <Suspense fallback={<CentreSkeleton label="Loading" />}>
    <ShownScreen />
  </Suspense>
);
