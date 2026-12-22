/**
 * A goal opened from another page of its Workspace shows in a drawer over
 * that page; a goal's address loaded directly (a reload, a shared link)
 * shows its full page. Next's intercepting route did this on the server;
 * this client state over the one route tree (D-378) does it now.
 */

import { routeOfSegments } from "../../preview-shell/frame";
import { shellSegmentsOf } from "../../preview-shell/navigation";

/** The address in view, and the page a goal's drawer opened over, if any. */
export type Shown = {
  readonly address: string;
  /** The page under the drawer, as path and query. */
  readonly backdrop?: string;
};

const routeOf = (address: string) =>
  routeOfSegments(shellSegmentsOf(address.split("?")[0] ?? ""));

const workspaceOf = (address: string) => {
  const route = routeOf(address);
  return route !== undefined && "workspaceId" in route
    ? route.workspaceId
    : undefined;
};

/**
 * What shows after the address changes from `shown` to `address`: a goal
 * keeps the page it opened over (or the one an earlier drawer kept), when
 * that page belongs to the goal's Workspace; any other address shows alone.
 */
export const nextShown = (shown: Shown, address: string): Shown => {
  if (shown.address === address) return shown;
  const route = routeOf(address);
  if (route?.kind !== "goal") return { address };
  const from = routeOf(shown.address);
  const backdrop =
    shown.backdrop ??
    (from !== undefined &&
    from.kind !== "goal" &&
    workspaceOf(shown.address) === route.workspaceId
      ? shown.address
      : undefined);
  return backdrop === undefined ? { address } : { address, backdrop };
};
