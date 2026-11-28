/**
 * Where the menu bar's links point and which screen a path is. The paths are
 * the route tree of the shell (`/preview/w/<workspace>/p/<project>/s/<session>`,
 * goals, routines, Agents, Settings).
 */

export const ROUTE_BASE = "/preview";

/** The screen the person is on; it decides which menus the bar shows. */
export type Screen =
  | { readonly kind: "other" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "settings" }
  | { readonly kind: "workspace" };

const decoded = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const segmentsOf = (pathname: string): readonly string[] =>
  pathname
    .replace(/[?#].*$/u, "")
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => decoded(segment));

export const workspaceHref = (workspaceId: string) =>
  `${ROUTE_BASE}/w/${encodeURIComponent(workspaceId)}`;

export const projectHref = (workspaceId: string, projectId: string) =>
  `${workspaceHref(workspaceId)}/p/${encodeURIComponent(projectId)}`;

/** The Settings list, or one of its pages (`account`, `node`, `providers`). */
export const settingsHref = (page?: string) =>
  page === undefined
    ? `${ROUTE_BASE}/settings`
    : `${ROUTE_BASE}/settings/${encodeURIComponent(page)}`;

/**
 * The screen of a path: a Project (and every page inside it, Sessions
 * included), a Workspace page, Settings, or `other` for a path outside the
 * shell.
 */
export const screenOf = (pathname: string): Screen => {
  const [root, area, workspaceId, next, projectId] = segmentsOf(pathname);
  if (root !== ROUTE_BASE.slice(1)) return { kind: "other" };
  if (area === "settings") return { kind: "settings" };
  if (area !== "w" || workspaceId === undefined) return { kind: "other" };
  return next === "p" && projectId !== undefined
    ? { kind: "project", projectId }
    : { kind: "workspace" };
};
