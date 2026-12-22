"use client";

import { agentIn } from "../..";
import {
  AGENT_TAB_PARAMETER,
  agentExecutorsOf,
  AgentSettings,
  agentTabOf,
  WorkspaceAgents,
} from "../../agents";
import { agentsOf, pathOf, type Route, usePreviewStore } from "../../frame";
import { type GoalColumnId, WorkspaceGoals } from "../../goals";
import {
  ShellRedirect,
  useNavigate,
  useReturnTo,
  useSearchParameter,
} from "../../navigation";
import { NewSessionNode } from "../../node-switch";
import {
  type CreatedRoutine,
  NEW_ROUTINE_PARAMETER,
  newRoutinePathOf,
  NewRoutineSheet,
  type RoutineCreating,
  RoutineDetail,
  ROUTINES_ANCHOR,
  RoutinesPage,
} from "../../routines";
import { ViewPlaceholder } from "../placeholders";

import { NotFoundPanel } from "./states";

/*
 * The pages' live islands: each reads the open Workspace's data from the
 * frame's store (the Node's, through the shell source) and renders the view
 * the server page names. The frame shows the skeleton or the sign-in prompt
 * until the Node's first answer, so these render with the Node's data and
 * nothing else.
 */

const useProjects = () =>
  usePreviewStore().data.projects.map(({ id, name }) => ({ id, name }));

/** `?receipt=<id>` shows the create's receipt on the new Routine's page. */
const RECEIPT_PARAMETER = "receipt";

/** The new Routine's page under its Project, with the Node's receipt. */
const createdPathOf = (workspaceId: string, created: CreatedRoutine) =>
  `${pathOf({
    kind: "project-routine",
    projectId: created.projectId,
    routineId: created.routineId,
    workspaceId,
  })}?${RECEIPT_PARAMETER}=${encodeURIComponent(created.receiptId)}`;

/** The Workspace's Agents, both kinds, as a table. */
export const LiveAgents = ({
  workspaceId,
}: {
  readonly workspaceId: string;
}) => {
  const { data } = usePreviewStore();
  return (
    <WorkspaceAgents
      executors={agentExecutorsOf(data)}
      mcpServers={data.pickerOptions?.mcpServers ?? []}
      projects={useProjects()}
      workspaceId={workspaceId}
    />
  );
};

/** An Agent's settings page; an id the Node does not list is not found. */
export const LiveAgentSettings = ({
  agentId,
  workspaceId,
}: {
  readonly agentId: string;
  readonly workspaceId: string;
}) => {
  const { data } = usePreviewStore();
  const projects = useProjects();
  const tab = agentTabOf(useSearchParameter(AGENT_TAB_PARAMETER));
  if (agentIn(data, agentId) === undefined)
    return <NotFoundPanel homeHref="/preview" />;
  return (
    <AgentSettings
      agentId={agentId}
      executors={agentExecutorsOf(data)}
      projects={projects}
      sessions={data.agentSessions?.[agentId] ?? []}
      tab={tab}
      workspaceId={workspaceId}
    />
  );
};

/**
 * The New Routine form of the page at `here`, open while its address
 * says `?new=1`: opening and closing it moves the address, and a created
 * Routine opens on its own page.
 */
export const useRoutineCreating = (
  workspaceId: string,
  here: string,
): RoutineCreating => {
  const { data } = usePreviewStore();
  const navigate = useNavigate();
  const returnTo = useReturnTo("replace");
  return {
    executors: agentExecutorsOf(data),
    onCreated: (created) => {
      navigate(createdPathOf(workspaceId, created));
    },
    onOpenChange: (open) => {
      if (open) navigate(newRoutinePathOf(here));
      else returnTo(here);
    },
    open: useSearchParameter(NEW_ROUTINE_PARAMETER) === "1",
  };
};

/**
 * The Workspace's Routines across its Projects: Scheduled (Active, Paused)
 * and Run history, narrowed in place by the Project filter. A Project's
 * own Routines live on its Home.
 */
export const LiveRoutines = ({
  workspaceId,
}: {
  readonly workspaceId: string;
}) => {
  const { data } = usePreviewStore();
  const creating = useRoutineCreating(
    workspaceId,
    pathOf({ kind: "routines", workspaceId }),
  );
  return (
    <RoutinesPage
      agents={agentsOf(data)}
      creating={creating}
      projects={useProjects()}
      workspaceId={workspaceId}
    />
  );
};

/**
 * A Project page's New Routine form, the Project picked: "New Routine" on
 * its Home and in the menu open it with `?new=1`. It mounts while open, so
 * each opening starts a fresh draft.
 */
export const ProjectRoutineForm = ({
  route,
}: {
  readonly route: Extract<Route, { readonly projectId: string }>;
}) => {
  const { data } = usePreviewStore();
  const projects = useProjects();
  const creating = useRoutineCreating(route.workspaceId, pathOf(route));
  return creating.open ? (
    <NewRoutineSheet
      agents={agentsOf(data)}
      creating={creating}
      projectId={route.projectId}
      projects={projects}
    />
  ) : null;
};

/** `p/<id>/routines`: the Project's Automation, scrolled to its Routines. */
export const ProjectRoutinesRedirect = ({
  projectId,
  workspaceId,
}: {
  readonly projectId: string;
  readonly workspaceId: string;
}) => (
  <ShellRedirect
    href={`${pathOf({ kind: "project", projectId, view: "automation", workspaceId })}#${ROUTINES_ANCHOR}`}
  />
);

/**
 * One Routine, read from the Node: its schedule, state, controls and runs.
 * Opened under a Project it does not belong to, it moves to its own
 * Project's address; after a create it shows the Node's receipt.
 */
export const LiveRoutine = ({
  projectId,
  routineId,
  workspaceId,
}: {
  /** The Project the address names; absent at the Workspace's level. */
  readonly projectId?: string;
  readonly routineId: string;
  readonly workspaceId?: string;
}) => {
  const { data } = usePreviewStore();
  const receipt = useSearchParameter(RECEIPT_PARAMETER);
  return (
    <RoutineDetail
      agents={agentsOf(data)}
      missing={<NotFoundPanel homeHref="/preview" />}
      projects={useProjects()}
      {...(projectId === undefined ? {} : { projectId })}
      {...(receipt === undefined
        ? {}
        : { receipt: `Created. Receipt ${receipt}.` })}
      {...(workspaceId === undefined
        ? {}
        : {
            renderElsewhere: (home: string) => (
              <ShellRedirect
                href={pathOf({
                  kind: "project-routine",
                  projectId: home,
                  routineId,
                  workspaceId,
                })}
              />
            ),
          })}
      routineId={routineId}
    />
  );
};

/** The organisation's goals, as a list or a board, in the lanes given. */
export const LiveGoals = ({
  creating,
  initialProject,
  lanes,
  workspaceId,
}: {
  readonly creating: boolean;
  readonly initialProject?: string;
  readonly lanes: readonly GoalColumnId[];
  readonly workspaceId: string;
}) => (
  <WorkspaceGoals
    creating={creating}
    initialProject={initialProject}
    lanes={lanes}
    projects={useProjects()}
    workspaceId={workspaceId}
  />
);

/** New Session, step 1: which Node, where the host reaches more than one, then which of its Projects. */
export const LiveNewSession = ({
  workspaceId,
}: {
  readonly workspaceId: string;
}) => {
  const projects = useProjects();
  return (
    <ViewPlaceholder
      before={<NewSessionNode />}
      line={
        projects.length === 0
          ? "This Workspace has no Project yet: a Session starts in a Project."
          : "In which Project?"
      }
      rows={projects.map((project) => ({
        href: pathOf({
          kind: "new-session",
          projectId: project.id,
          workspaceId,
        }),
        id: project.id,
        title: project.name,
      }))}
      title="New Session"
    />
  );
};
