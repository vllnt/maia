/**
 * What the left sidebar shows, read from the address alone: the Workspace
 * rail by default, the Settings sections under `/preview/settings`, and an
 * Agent's settings tabs on its settings page. No state of its own, so a deep
 * link, a reload and Back always show the sidebar the page belongs to.
 */

import { PREVIEW_PATH } from "../routes";

export type SidebarContext =
  | {
      readonly agentId: string;
      readonly kind: "agent-settings";
      readonly workspaceId: string;
    }
  | { readonly kind: "settings"; readonly section?: string }
  | { readonly kind: "workspace" };

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** The sidebar's contents for the layout segments under `/preview`. */
export const sidebarContextOf = (raw: readonly string[]): SidebarContext => {
  const segments = raw.map(decode);
  const [scope, workspaceId, page, agentId, leaf] = segments;
  if (scope === "settings")
    return workspaceId === undefined
      ? { kind: "settings" }
      : { kind: "settings", section: workspaceId };
  if (
    scope === "w" &&
    workspaceId !== undefined &&
    page === "agents" &&
    agentId !== undefined &&
    leaf === "settings" &&
    segments.length === 5
  )
    return { agentId, kind: "agent-settings", workspaceId };
  return { kind: "workspace" };
};

/** Where the browser remembers the last Workspace page, for "Back to app". */
export const LAST_APP_PATH_KEY = "maia.preview.last-app-path";

const APP_PREFIX = `${PREVIEW_PATH}/w/`;

/** Whether a path is a Workspace page: one "Back to app" may return to. */
export const isAppPath = (path: string | undefined): path is string =>
  path !== undefined &&
  path.startsWith(APP_PREFIX) &&
  path.length > APP_PREFIX.length &&
  !path.includes("//");

/** The path of the layout segments under `/preview` (still encoded, as the router gives them). */
export const appPathOf = (raw: readonly string[]): string =>
  [PREVIEW_PATH, ...raw].join("/");

/**
 * Where "Back to app" leads: the last Workspace page this browser showed,
 * else the open Workspace's home, else the preview's start.
 */
export const backToAppHrefOf = (
  lastAppPath?: string,
  workspaceId?: string,
): string => {
  if (isAppPath(lastAppPath)) return lastAppPath;
  return workspaceId === undefined || workspaceId === ""
    ? PREVIEW_PATH
    : `${APP_PREFIX}${encodeURIComponent(workspaceId)}`;
};
