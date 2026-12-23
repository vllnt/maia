import type { PreviewData } from "../../..";
import type { ConversationRef, Route } from "../address";
import { agentsOf } from "../rail";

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
