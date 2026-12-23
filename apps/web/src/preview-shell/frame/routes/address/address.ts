/**
 * The preview's routes (ROUTES.md) as plain data: which page the URL names,
 * the path of a page, and what the frame's rail and right panel show for it.
 * The frame reads the route from the selected layout segments, so reload
 * and back/forward restore every selection.
 */

export const PREVIEW_PATH = "/preview";

/** Which conversation the centre shows. */
export type ConversationRef =
  | { readonly agentId: string; readonly kind: "agent" }
  | { readonly kind: "new"; readonly projectId: string }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "session"; readonly sessionId: string };

/**
 * The right panel's tab on a Project's page (`?panel=`): Home (its Sessions
 * and goals) by default, Automation (its Agents and Routines), GitHub (its
 * repository's pull requests and issues), or its Settings. The centre always
 * shows the Project's chat.
 */
export type ProjectView = "automation" | "github" | "home" | "settings";

/** The tab a `?panel=` value names; Home for anything else. */
export const projectViewOf = (panel?: string): ProjectView =>
  panel === "settings" || panel === "automation" || panel === "github"
    ? panel
    : "home";

type InWorkspace = { readonly workspaceId: string };

export type Route =
  | (InWorkspace & {
      readonly agentId: string;
      readonly kind: "agent";
      readonly sessionId?: string;
    })
  | (InWorkspace & { readonly goalId: string; readonly kind: "goal" })
  | (InWorkspace & { readonly kind: "agents" })
  | (InWorkspace & { readonly kind: "goals" })
  | (InWorkspace & { readonly kind: "inbox" })
  | (InWorkspace & {
      readonly kind: "loose-session";
      readonly sessionId: string;
    })
  | (InWorkspace & { readonly kind: "new" })
  | (InWorkspace & { readonly kind: "new-loose" })
  | (InWorkspace & { readonly kind: "new-session"; readonly projectId: string })
  | (InWorkspace & {
      readonly kind: "project";
      readonly projectId: string;
      readonly view: ProjectView;
    })
  | (InWorkspace & {
      readonly kind: "project-routine";
      readonly projectId: string;
      readonly routineId: string;
    })
  | (InWorkspace & { readonly kind: "routine"; readonly routineId: string })
  | (InWorkspace & { readonly kind: "routines" })
  | (InWorkspace & {
      readonly kind: "session";
      readonly projectId: string;
      readonly sessionId: string;
    })
  | (InWorkspace & { readonly kind: "workspace" })
  | {
      readonly kind: "settings";
      /** A Settings section, by its id; absent opens Settings itself. */
      readonly section?: string;
    };

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** `p/<projectId>/…` inside a Workspace. */
const projectRouteOf = (
  workspaceId: string,
  projectId: string,
  rest: readonly string[],
): Route | undefined => {
  const [first, second] = rest;
  // `p/<id>/routines` reads as the Project's page; the page redirects it to Automation.
  if (first === undefined || (first === "routines" && second === undefined))
    return { kind: "project", projectId, view: "home", workspaceId };
  if (first === "routines" && second !== undefined)
    return {
      kind: "project-routine",
      projectId,
      routineId: second,
      workspaceId,
    };
  if (first === "s" && second === "new")
    return { kind: "new-session", projectId, workspaceId };
  return first === "s" && second !== undefined
    ? { kind: "session", projectId, sessionId: second, workspaceId }
    : undefined;
};

/** A list page (`tasks`) or one of its items (`tasks/<id>`); `goals` is the Tasks page's old address. */
const listRouteOf = (
  workspaceId: string,
  [list, id, third, fourth]: readonly string[],
): Route | undefined => {
  if (list === "tasks" || list === "goals")
    return id === undefined
      ? { kind: "goals", workspaceId }
      : { goalId: id, kind: "goal", workspaceId };
  if (list === "inbox")
    return id === undefined ? { kind: "inbox", workspaceId } : undefined;
  if (list === "routines")
    return id === undefined
      ? { kind: "routines", workspaceId }
      : { kind: "routine", routineId: id, workspaceId };
  if (list !== "agents") return undefined;
  if (id === undefined) return { kind: "agents", workspaceId };
  return third === "s" && fourth !== undefined
    ? { agentId: id, kind: "agent", sessionId: fourth, workspaceId }
    : { agentId: id, kind: "agent", workspaceId };
};

/** The route of the layout segments under `/preview`; `undefined` for `/preview` itself. */
export const routeOfSegments = (raw: readonly string[]): Route | undefined => {
  const segments = raw.map(decode);
  const [scope, workspaceId, page, ...rest] = segments;
  // Under `/preview/settings` the second segment is the section, not a Workspace.
  if (scope === "settings")
    return workspaceId === undefined
      ? { kind: "settings" }
      : { kind: "settings", section: workspaceId };
  if (scope !== "w" || workspaceId === undefined) return undefined;
  if (page === undefined) return { kind: "workspace", workspaceId };
  if (page === "new") return { kind: "new", workspaceId };
  if (page === "s" && rest.length === 1 && rest[0] !== undefined)
    return rest[0] === "new"
      ? { kind: "new-loose", workspaceId }
      : { kind: "loose-session", sessionId: rest[0], workspaceId };
  if (page === "p" && rest[0] !== undefined)
    return projectRouteOf(workspaceId, rest[0], rest.slice(1));
  return listRouteOf(workspaceId, [page, ...rest]);
};

const join = (...parts: readonly string[]) =>
  [PREVIEW_PATH, ...parts.map((part) => encodeURIComponent(part))].join("/");

const projectPathOf = (
  route: Extract<Route, { readonly projectId: string }>,
) => {
  const base = ["w", route.workspaceId, "p", route.projectId];
  if (route.kind === "new-session") return join(...base, "s", "new");
  if (route.kind === "session") return join(...base, "s", route.sessionId);
  if (route.kind === "project-routine")
    return join(...base, "routines", route.routineId);
  return route.view === "home"
    ? join(...base)
    : `${join(...base)}?panel=${route.view}`;
};

/** The path of a route. */
export const pathOf = (route: Route): string => {
  if (route.kind === "settings")
    return route.section === undefined
      ? join("settings")
      : join("settings", route.section);
  if ("projectId" in route) return projectPathOf(route);
  const base = ["w", route.workspaceId];
  switch (route.kind) {
    case "agent":
      return route.sessionId === undefined
        ? join(...base, "agents", route.agentId)
        : join(...base, "agents", route.agentId, "s", route.sessionId);
    case "goal":
      return join(...base, "tasks", route.goalId);
    case "loose-session":
      return join(...base, "s", route.sessionId);
    case "new-loose":
      return join(...base, "s", "new");
    case "routine":
      return join(...base, "routines", route.routineId);
    case "workspace":
      return join(...base);
    case "agents":
    case "goals":
    case "inbox":
    case "new":
    case "routines":
      return join(...base, route.kind === "goals" ? "tasks" : route.kind);
  }
};

/**
 * The address of a Project's Home with one of its pages open: the Home tab,
 * then `?page=<slug>`; without a slug, the Home page itself. `?panel=page`,
 * the address of the Page tab that Home took in, opens the Home too.
 */
export const projectPageHrefOf = (
  route: Extract<Route, { readonly kind: "project" }>,
  slug?: string,
): string => {
  const home = pathOf({ ...route, view: "home" });
  return slug === undefined ? home : `${home}?page=${encodeURIComponent(slug)}`;
};

/**
 * Whether a page has the right panel: a Project, a Session (in a Project,
 * in none, or an Agent's) and an Agent's chat do; the Workspace home, the
 * Inbox, Tasks, Agents, Routines and Settings do not, so their own views
 * get the width.
 */
const PANEL_KINDS: ReadonlySet<string> = new Set([
  "agent",
  "loose-session",
  "new-loose",
  "new-session",
  "project",
  "session",
]);

export const hasProjectPanel = (route?: Route) =>
  route !== undefined && PANEL_KINDS.has(route.kind);

/** The Session a page shows in the centre: a Project's, one in no Project or an Agent's; none elsewhere. */
export const shownSessionIdOf = (route?: Route): string | undefined =>
  route !== undefined && "sessionId" in route ? route.sessionId : undefined;

/**
 * A Project's page with one of its panel tabs named in the address, Home
 * too: a link that names its tab shows the panel, on a phone as its sheet.
 */
export const projectPanelHrefOf = (
  workspaceId: string,
  projectId: string,
  view: ProjectView,
): string => {
  const path = pathOf({ kind: "project", projectId, view, workspaceId });
  return view === "home" ? `${path}?panel=home` : path;
};
