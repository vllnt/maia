import type { PreviewData, SessionRow } from "../../..";
import type { Route } from "../address";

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
