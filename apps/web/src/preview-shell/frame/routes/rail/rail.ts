import type { PreviewData } from "../../..";
import type { RailTarget } from "../../../rail";
import type { Route } from "../address";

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
