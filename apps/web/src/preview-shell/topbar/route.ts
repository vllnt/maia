/**
 * Where the top bar's links point. The paths are the route tree of the
 * shell (`/preview/w/<workspace>/p/<project>/s/<session>`, goals,
 * routines, Agents, Settings).
 */

export const ROUTE_BASE = "/preview";

export const workspaceHref = (workspaceId: string) =>
  `${ROUTE_BASE}/w/${encodeURIComponent(workspaceId)}`;

export const projectHref = (workspaceId: string, projectId: string) =>
  `${workspaceHref(workspaceId)}/p/${encodeURIComponent(projectId)}`;

/** The Settings list, or one of its pages (`account`, `node`, `providers`). */
export const settingsHref = (page?: string) =>
  page === undefined
    ? `${ROUTE_BASE}/settings`
    : `${ROUTE_BASE}/settings/${encodeURIComponent(page)}`;
