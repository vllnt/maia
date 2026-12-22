/**
 * The preview's routes (ROUTES.md) as plain data: which page the URL names,
 * the path of a page, and what the frame's rail and right panel show for it.
 * The frame reads the route from the selected layout segments, so reload
 * and back/forward restore every selection.
 */

import type { PreviewData, SessionRow } from "../..";
import type { RailTarget } from "../../rail";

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

/** The Assistant's row for its chat, the Agent's own row for another Agent's. */
const agentTargetOf = (agentId: string, assistantId?: string): RailTarget =>
  agentId === assistantId ? { kind: "assistant" } : { agentId, kind: "agent" };

/** A Project's rail row, with the Session a Session page shows. */
const projectTargetOf = (
  route: Extract<Route, { readonly projectId: string }>,
): RailTarget => ({
  kind: "project",
  projectId: route.projectId,
  ...(route.kind === "session" ? { sessionId: route.sessionId } : {}),
});

/** The rail row a route highlights: a Project's own row on each of its pages, and the row of the Session it shows. */
export const railTargetOf = (
  route: Route | undefined,
  assistantId?: string,
): RailTarget | undefined => {
  if (route !== undefined && "projectId" in route)
    return projectTargetOf(route);
  switch (route?.kind) {
    case "agent":
      return agentTargetOf(route.agentId, assistantId);
    case "agents":
    case "goals":
    case "inbox":
    case "routines":
    case "settings":
      return { kind: route.kind };
    case "goal":
      return { kind: "goals" };
    case "routine":
      return { kind: "routines" };
    case "workspace":
      return { kind: "assistant" };
    case "loose-session":
    case "new":
    case "new-loose":
    case undefined:
      return undefined;
  }
};

/** A Project row leads to its Home, and a Session row in it to that Session. */
const projectRowRouteOf = (
  workspaceId: string,
  target: Extract<RailTarget, { readonly kind: "project" }>,
): Route => {
  const { projectId, sessionId } = target;
  return sessionId === undefined
    ? { kind: "project", projectId, view: "home", workspaceId }
    : { kind: "session", projectId, sessionId, workspaceId };
};

/** The route a rail row leads to. */
export const railRouteOf = (
  workspaceId: string,
  target: RailTarget,
  assistantId?: string,
): Route => {
  switch (target.kind) {
    case "agent":
      return { agentId: target.agentId, kind: "agent", workspaceId };
    case "assistant":
      return assistantId === undefined
        ? { kind: "agents", workspaceId }
        : { agentId: assistantId, kind: "agent", workspaceId };
    case "project":
      return projectRowRouteOf(workspaceId, target);
    case "settings":
      return { kind: "settings" };
    case "workspace":
      return { kind: "workspace", workspaceId: target.workspaceId };
    case "agents":
    case "goals":
    case "inbox":
    case "routines":
      return { kind: target.kind, workspaceId };
  }
};

/** The Assistant first, then the Workspace's other Agents. */
export const agentsOf = (data: PreviewData) => [
  ...(data.assistant === undefined ? [] : [data.assistant]),
  ...(data.agents ?? []),
];

/**
 * The Project the right dock's Home, goals and settings belong to: the
 * route's own Project, or the Project an Agent of one Project works in;
 * none for a Workspace Agent and for the Workspace's pages.
 */
export const dockProjectIdOf = (
  data: PreviewData,
  route?: Route,
): string | undefined => {
  if (route !== undefined && "projectId" in route) return route.projectId;
  if (route?.kind !== "agent") return undefined;
  const scope = agentsOf(data).find(({ id }) => id === route.agentId)?.scope;
  return scope?.kind === "project" ? scope.projectId : undefined;
};

export type PanelView = {
  readonly selectedSessionId?: string;
  readonly sessions: readonly SessionRow[];
};

/** The Project a Session sits in; none for one in no Project. */
const ownerOf = (data: PreviewData, sessionId: string) =>
  data.projects.find(({ sessions }) =>
    sessions.some(({ id }) => id === sessionId),
  );

/**
 * The Sessions the right panel's Home lists: a Project's on its pages, the
 * ones an Agent started in its chat, the ones in no Project on the
 * Workspace's Home and New Session pages (Home itself lists every Session,
 * so the panel never repeats it), and every Session on the Workspace's other
 * pages. A Project's Session opened at the Workspace's level lists its
 * Project's, so the panel never says "No Sessions yet" beside an open one.
 */
export const panelOf = (data: PreviewData, route?: Route): PanelView => {
  if (route !== undefined && "projectId" in route) {
    const project = data.projects.find(({ id }) => id === route.projectId);
    return {
      sessions: project?.sessions ?? [],
      ...(route.kind === "session"
        ? { selectedSessionId: route.sessionId }
        : {}),
    };
  }
  if (route?.kind === "agent")
    return {
      sessions: data.agentSessions?.[route.agentId] ?? [],
      ...(route.sessionId === undefined
        ? {}
        : { selectedSessionId: route.sessionId }),
    };
  const loose = data.looseSessions ?? [];
  if (route?.kind === "loose-session")
    return {
      selectedSessionId: route.sessionId,
      sessions: ownerOf(data, route.sessionId)?.sessions ?? loose,
    };
  if (route?.kind === "workspace" || route?.kind === "new-loose")
    return { sessions: loose };
  return {
    sessions: [...loose, ...data.projects.flatMap(({ sessions }) => sessions)],
  };
};

/**
 * Where picking a Session in the panel goes: under the open Agent, else its
 * Project's page, else its own page when it sits in no Project.
 */
export const sessionRouteOf = (
  data: PreviewData,
  route: Route | undefined,
  sessionId: string,
): Route | undefined => {
  if (route === undefined || route.kind === "settings") return undefined;
  const at = { sessionId, workspaceId: route.workspaceId };
  if (route.kind === "agent")
    return { ...at, agentId: route.agentId, kind: "agent" };
  const project = ownerOf(data, sessionId);
  if (project !== undefined)
    return { ...at, kind: "session", projectId: project.id };
  return data.looseSessions?.some(({ id }) => id === sessionId)
    ? { ...at, kind: "loose-session" }
    : undefined;
};

/** What the centre's conversation shows, and where its back link leads. */
export type CentreChat = {
  readonly back?: { readonly label: string; readonly route: Route };
  readonly show: ConversationRef;
};

const projectNameOf = (data: PreviewData, projectId: string) =>
  data.projects.find(({ id }) => id === projectId)?.name ?? projectId;

const agentNameOf = (data: PreviewData, agentId: string) =>
  agentsOf(data).find(({ id }) => id === agentId)?.name ?? agentId;

type AgentRoute = Extract<Route, { readonly kind: "agent" }>;
type SessionRoute = Extract<Route, { readonly kind: "session" }>;

/** An Agent's chat, or a Session it started with a way back to the chat. */
const agentChatOf = (data: PreviewData, route: AgentRoute): CentreChat => {
  const { agentId, sessionId, workspaceId } = route;
  if (sessionId === undefined) return { show: { agentId, kind: "agent" } };
  return {
    back: {
      label: agentNameOf(data, agentId),
      route: { agentId, kind: "agent", workspaceId },
    },
    show: { kind: "session", sessionId },
  };
};

/** A Project's Session full page, with a way back to the Project's chat. */
const sessionChatOf = (data: PreviewData, route: SessionRoute): CentreChat => {
  const { projectId, sessionId, workspaceId } = route;
  return {
    back: {
      label: projectNameOf(data, projectId),
      route: { kind: "project", projectId, view: "home", workspaceId },
    },
    show: { kind: "session", sessionId },
  };
};

/**
 * The Project id a new Session with no Project carries to the conversation
 * view, which names a Project for every new Session. The frame resolves it
 * to "No Project"; no Project has this id.
 */
export const NO_PROJECT_ID = "";

/**
 * The data the conversation view reads: the Workspace's, with the Sessions
 * in no Project under a "No Project" entry the view's lookups find by
 * `NO_PROJECT_ID`. The rail and the panels never see that entry; it goes
 * once the view reads `looseSessions` itself.
 */
export const conversationDataOf = (data: PreviewData): PreviewData =>
  data.looseSessions === undefined
    ? data
    : {
        ...data,
        projects: [
          ...data.projects,
          {
            avatar: { initial: "–", tone: 1 },
            id: NO_PROJECT_ID,
            name: "No Project",
            sessions: data.looseSessions,
            unread: 0,
          },
        ],
      };

/** When a Project's newest Session last changed, in milliseconds; none for a Project with no dated Session. */
const lastActiveAt = (project: PreviewData["projects"][number]) =>
  Math.max(
    Number.NEGATIVE_INFINITY,
    ...project.sessions.flatMap(({ updatedAt }) => {
      const at = updatedAt === undefined ? Number.NaN : Date.parse(updatedAt);
      return Number.isNaN(at) ? [] : [at];
    }),
  );

/** The Project used last: the one whose Session changed last, else the first listed. */
export const lastUsedProjectOf = ({
  projects,
}: Pick<PreviewData, "projects">) => {
  const [first, ...rest] = projects;
  return first === undefined
    ? undefined
    : rest.reduce(
        (best, project) =>
          lastActiveAt(project) > lastActiveAt(best) ? project : best,
        first,
      );
};

/**
 * The route a New Session page drafts on. A Workspace's New Session with no
 * Project drafts in the Project used last while the data holds no Session
 * outside a Project (the Node keeps none): the first message starts the
 * Session there, and the composer's Project chip switches it. Every other
 * route stays, and so does a Workspace with no Project.
 */
export const draftRouteOf = (data: PreviewData, route: Route): Route => {
  if (route.kind !== "new-loose" || data.looseSessions !== undefined)
    return route;
  const project = lastUsedProjectOf(data);
  return project === undefined
    ? route
    : {
        kind: "new-session",
        projectId: project.id,
        workspaceId: route.workspaceId,
      };
};

/** A Session in no Project, with a way back to the Workspace's home. */
const looseChatOf = ({
  sessionId,
  workspaceId,
}: Extract<Route, { readonly kind: "loose-session" }>): CentreChat => ({
  back: { label: "Home", route: { kind: "workspace", workspaceId } },
  show: { kind: "session", sessionId },
});

/** The Workspace's home: the Assistant's chat. */
const homeChatOf = (data: PreviewData): CentreChat | undefined =>
  data.assistant === undefined
    ? undefined
    : { show: { agentId: data.assistant.id, kind: "agent" } };

/** A Project page's conversation: its chat, a new Session or a Session; none on a Routine's page. */
const projectChatOf = (
  data: PreviewData,
  route: Extract<Route, { readonly projectId: string }>,
): CentreChat | undefined => {
  switch (route.kind) {
    case "new-session":
      return { show: { kind: "new", projectId: route.projectId } };
    case "project":
      return { show: { kind: "project", projectId: route.projectId } };
    case "session":
      return sessionChatOf(data, route);
    case "project-routine":
      return undefined;
  }
};

/**
 * The conversation a route shows in the centre: a Project's chat, a Session
 * full page (back to the Project's or the Agent's chat, or the Workspace's
 * home for one in no Project), an Agent's chat, the Assistant's on the
 * Workspace's home, or a new Session. Other pages show no conversation.
 */
export const centreChatOf = (
  data: PreviewData,
  route: Route,
): CentreChat | undefined => {
  if ("projectId" in route) return projectChatOf(data, route);
  switch (route.kind) {
    case "agent":
      return agentChatOf(data, route);
    case "loose-session":
      return looseChatOf(route);
    case "new-loose":
      return { show: { kind: "new", projectId: NO_PROJECT_ID } };
    case "workspace":
      return homeChatOf(data);
    case "agents":
    case "goal":
    case "goals":
    case "inbox":
    case "new":
    case "routine":
    case "routines":
    case "settings":
      return undefined;
  }
};
