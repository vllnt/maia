import type { Route } from "../../frame";
import type { UsageLevel } from "../../usage-slot";

/**
 * The level the Usage pane covers: the Session in view, else the Agent or
 * Project in view, else the Workspace. Settings names no Workspace, so it
 * has none.
 */
export const usageLevelOf = (route?: Route): undefined | UsageLevel => {
  if (route === undefined || route.kind === "settings") return undefined;
  if ("sessionId" in route && route.sessionId !== undefined)
    return { kind: "session", sessionId: route.sessionId };
  if (route.kind === "agent") return { agentId: route.agentId, kind: "agent" };
  if ("projectId" in route)
    return { kind: "project", projectId: route.projectId };
  return { kind: "workspace", workspaceId: route.workspaceId };
};
