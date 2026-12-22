/**
 * Every mentionable object of a Workspace, from the shell's view model, the
 * roster and the tasks the caller passes (goals live in their own
 * scope, which imports this one's picker). Each candidate carries its access
 * scope; `mentionMatches` drops what the viewer may not see.
 */

import type { AgentRow, PreviewData, Project, Workspace } from "../..";
import { agentPrincipalOf, type Principal, type Roster } from "../../people";
import type { AccessScope, MentionTarget } from "../model";
import { type Directory, NODE_DIRECTORY } from "../model";

import {
  agentPath,
  goalPath,
  projectPath,
  sessionPath,
  settingsPath,
  workspacePath,
} from "./paths";

/** A goal or board task, as much of it as a mention needs. */
export type MentionTask = {
  readonly id: string;
  /** Absent: an organisation goal. */
  readonly projectId?: string;
  readonly title: string;
};

export type MentionSources = {
  readonly data: PreviewData;
  /** Who may open what, and the Projects the viewer may not: the Node's when absent. */
  readonly directory?: Directory;
  readonly roster: Roster;
  readonly tasks?: readonly MentionTask[];
  readonly workspaceId: string;
};

/** A Project lists its newest Sessions first; the first three count as recent. */
const RECENT_SESSIONS = 3;

/** What every candidate of one Workspace shares. */
type Place = {
  readonly accessOf: Directory["accessOf"];
  /** The Workspace's name, the first part of every `where`. */
  readonly name: string;
  readonly projects: readonly Project[];
  readonly workspaceId: string;
};

const scopeIn = (place: Place, projectId?: string): AccessScope =>
  projectId === undefined
    ? { workspaceId: place.workspaceId }
    : {
        project: place.accessOf(place.workspaceId, projectId),
        workspaceId: place.workspaceId,
      };

const principalTarget = (
  place: Place,
  principal: Principal,
): MentionTarget => ({
  href: settingsPath(),
  id: principal.id,
  kind: principal.kind === "team" ? "team" : "person",
  label: principal.name,
  principal,
  projectIds: [],
  ...(principal.presence === "offline"
    ? {}
    : { recent: principal.presence === "here" ? 0 : 1 }),
  scope: { workspaceId: place.workspaceId },
  where: place.name,
});

const agentTarget = (place: Place, agent: AgentRow): MentionTarget => {
  const home =
    agent.scope.kind === "project" ? agent.scope.projectId : undefined;
  const busy = agent.state === "working" || agent.state === "needs-you";
  return {
    href: agentPath(place.workspaceId, agent.id),
    id: agent.id,
    kind: "agent",
    label: agent.name,
    principal: agentPrincipalOf(agent),
    projectIds:
      agent.scope.kind === "project"
        ? [agent.scope.projectId]
        : agent.scope.projectIds,
    ...(busy ? { recent: 0 } : {}),
    scope: scopeIn(place, home),
    where: place.name,
  };
};

const projectTargets = (
  place: Place,
  project: Project,
): readonly MentionTarget[] => {
  const scope = scopeIn(place, project.id);
  const sessions = project.sessions.map((session, index): MentionTarget => ({
    href: sessionPath(place.workspaceId, session.id, project.id),
    id: session.id,
    kind: "session",
    label: session.title,
    projectIds: [project.id],
    ...(index < RECENT_SESSIONS ? { recent: index } : {}),
    scope,
    where: `${place.name} › ${project.name}`,
  }));
  const own: MentionTarget = {
    href: projectPath(place.workspaceId, project.id),
    id: project.id,
    kind: "project",
    label: project.name,
    projectIds: [project.id],
    scope,
    where: place.name,
  };
  return [own, ...sessions];
};

const taskTarget = (place: Place, task: MentionTask): MentionTarget => {
  const project = place.projects.find(({ id }) => id === task.projectId);
  return {
    href: goalPath(place.workspaceId, task.id),
    id: task.id,
    kind: "task",
    label: task.title,
    projectIds: task.projectId === undefined ? [] : [task.projectId],
    scope: scopeIn(place, task.projectId),
    where:
      project === undefined ? place.name : `${place.name} › ${project.name}`,
  };
};

const workspaceTarget = (
  place: Place,
  workspace: Workspace,
): MentionTarget => ({
  href: workspacePath(workspace.id),
  id: workspace.id,
  kind: "workspace",
  label: workspace.name,
  projectIds: [],
  ...(workspace.id === place.workspaceId ? { recent: 0 } : {}),
  scope: { workspaceId: workspace.id },
});

const looseTargets = (place: Place, data: PreviewData) =>
  (data.looseSessions ?? []).map((session): MentionTarget => ({
    href: sessionPath(place.workspaceId, session.id),
    id: session.id,
    kind: "session",
    label: session.title,
    projectIds: [],
    scope: { workspaceId: place.workspaceId },
    where: `${place.name} › No Project`,
  }));

/** The mention candidates of one Workspace, before the access check. */
export const mentionCatalogOf = ({
  data,
  directory = NODE_DIRECTORY,
  roster,
  tasks = [],
  workspaceId,
}: MentionSources): readonly MentionTarget[] => {
  const workspaces = data.workspaces ?? [];
  const place: Place = {
    accessOf: directory.accessOf,
    name: workspaces.find(({ id }) => id === workspaceId)?.name ?? "Workspace",
    projects: [...data.projects, ...directory.hiddenProjectsOf(workspaceId)],
    workspaceId,
  };
  const agents = [data.assistant, ...(data.agents ?? [])].filter(
    (agent) => agent !== undefined,
  );
  return [
    ...roster.principals
      .filter(({ id, kind }) => kind !== "agent" && id !== roster.viewerId)
      .map((principal) => principalTarget(place, principal)),
    ...agents.map((agent) => agentTarget(place, agent)),
    ...place.projects.flatMap((project) => projectTargets(place, project)),
    ...looseTargets(place, data),
    ...tasks.map((task) => taskTarget(place, task)),
    ...workspaces.map((workspace) => workspaceTarget(place, workspace)),
  ];
};
