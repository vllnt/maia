/**
 * The names that stand for the ids in the URL, read from the open Workspace's
 * data. The top bar's mobile title reads them. An id the data does not know
 * stays out, so the caller falls back to the id itself.
 */

import type { PreviewData, SessionRow } from "../..";
import { agentsOf, type Route } from "../routes";

/** The names the ids in the URL stand for; each is absent when the data lacks it. */
export type RouteLabels = {
  readonly agent?: string;
  readonly project?: string;
  readonly routine?: string;
  readonly session?: string;
  readonly workspace?: string;
};

const sessionsOf = (data: PreviewData): readonly SessionRow[] => [
  ...(data.looseSessions ?? []),
  ...data.projects.flatMap(({ sessions }) => sessions),
  ...Object.values(data.agentSessions ?? {}).flat(),
];

const label = (key: keyof RouteLabels, name?: string): RouteLabels =>
  name === undefined ? {} : { [key]: name };

const find = <TRow extends { readonly id: string }>(
  rows: readonly TRow[] | undefined,
  id: string | undefined,
) => (id === undefined ? undefined : rows?.find((row) => row.id === id));

export const crumbLabelsOf = (
  data: PreviewData,
  route?: Route,
): RouteLabels => {
  if (route === undefined || route.kind === "settings") return {};
  const projectId = "projectId" in route ? route.projectId : undefined;
  const sessionId = "sessionId" in route ? route.sessionId : undefined;
  const agentId = "agentId" in route ? route.agentId : undefined;
  const routineId = "routineId" in route ? route.routineId : undefined;
  return {
    ...label("workspace", find(data.workspaces, route.workspaceId)?.name),
    ...label("project", find(data.projects, projectId)?.name),
    ...label("session", find(sessionsOf(data), sessionId)?.title),
    ...label("agent", find(agentsOf(data), agentId)?.name),
    ...label("routine", find(data.routines, routineId)?.name),
  };
};
