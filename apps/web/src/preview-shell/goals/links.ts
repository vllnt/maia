/**
 * Where a goal view links to. The frame's routes own the URLs; a view
 * receives these builders, so a route change never touches a view.
 */

import type { GoalSession } from "./changes";

/** A Session's full page; undefined when it has no page to open. */
type SessionHref = (session: GoalSession) => string | undefined;

export type GoalLinks = {
  /** An Agent's chat. */
  readonly agent: (agentId: string) => string;
  /** A goal's detail: the drawer over the list, or its full page on reload. */
  readonly goal: (goalId: string) => string;
  /** The Workspace Tasks page, scoped to one Project (`?project=`) when given. */
  readonly goals: (projectId?: string) => string;
  readonly session: SessionHref;
};

/** The `/preview` routes (ROUTES.md) of one Workspace. */
export const previewGoalLinksOf = (workspaceId: string): GoalLinks => {
  const base = `/preview/w/${encodeURIComponent(workspaceId)}`;
  return {
    agent: (agentId) => `${base}/agents/${encodeURIComponent(agentId)}`,
    goal: (goalId) => `${base}/tasks/${encodeURIComponent(goalId)}`,
    goals: (projectId) =>
      projectId === undefined
        ? `${base}/tasks`
        : `${base}/tasks?project=${encodeURIComponent(projectId)}`,
    session: (session) =>
      session.projectId === undefined
        ? undefined
        : `${base}/p/${encodeURIComponent(session.projectId)}/s/${encodeURIComponent(session.id)}`,
  };
};
