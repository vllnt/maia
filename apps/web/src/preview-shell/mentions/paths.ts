/**
 * The route each mention links to, in the URL shapes of the preview's
 * `ROUTES.md` (`frame/routes.ts` owns them; `paths.test.ts` checks these
 * against its `pathOf`, so the two cannot drift). Kept here so the mention
 * scope does not import the frame, which imports the conversation that
 * imports mentions.
 */

const PREVIEW = "/preview";

const join = (...parts: readonly string[]) =>
  [PREVIEW, ...parts.map((part) => encodeURIComponent(part))].join("/");

export const workspacePath = (workspaceId: string) => join("w", workspaceId);

export const projectPath = (workspaceId: string, projectId: string) =>
  join("w", workspaceId, "p", projectId);

export const sessionPath = (
  workspaceId: string,
  sessionId: string,
  projectId?: string,
) =>
  projectId === undefined
    ? join("w", workspaceId, "s", sessionId)
    : join("w", workspaceId, "p", projectId, "s", sessionId);

export const agentPath = (workspaceId: string, agentId: string) =>
  join("w", workspaceId, "agents", agentId);

export const goalPath = (workspaceId: string, goalId: string) =>
  join("w", workspaceId, "goals", goalId);

/** People and Teams open in Settings' Workspace section, which holds members, roles and Teams. */
export const settingsPath = () => join("settings", "workspace");
