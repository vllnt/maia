import type { Route } from "../preview-shell";
import type { SessionEntry } from "../session-state";

import type { LiveSnapshot } from "./assemble";
import { managerOf } from "./project";

/**
 * What a message on a route reaches on the Node: the Project's manager (to
 * start when it has none), a Session, or a new Session of a Project. A route
 * the Node holds nothing for (a sample Agent, a Session no Project of the
 * Node holds) has no target: the sample data answers it.
 */
export type Target =
  | { readonly entry: SessionEntry; readonly kind: "session" }
  | {
      readonly kind: "manager";
      /** Absent: the Project has no manager yet, and the message starts one. */
      readonly manager?: SessionEntry;
      readonly projectId: string;
    }
  | { readonly kind: "new"; readonly projectId: string };

const entriesOf = (live: LiveSnapshot) => [...live.byProject.values()].flat();

const sessionTarget = (
  live: LiveSnapshot,
  sessionId: string | undefined,
): Target | undefined => {
  const entry = entriesOf(live).find(({ session }) => session.id === sessionId);
  return entry === undefined ? undefined : { entry, kind: "session" };
};

const isLiveProject = (live: LiveSnapshot, projectId: string) =>
  live.projects.some(({ id }) => id === projectId);

type RouteOf<TKind extends Route["kind"]> = Extract<
  Route,
  { readonly kind: TKind }
>;

const managerTarget = (
  live: LiveSnapshot,
  { projectId }: RouteOf<"project">,
): Target | undefined => {
  if (!isLiveProject(live, projectId)) return undefined;
  const manager = managerOf(live.byProject.get(projectId) ?? []);
  return manager === undefined
    ? { kind: "manager", projectId }
    : { kind: "manager", manager, projectId };
};

const agentTarget = (live: LiveSnapshot, route: RouteOf<"agent">) => {
  const home = live.agents?.find(({ id }) => id === route.agentId)?.spec
    .homeSessionId;
  return sessionTarget(live, route.sessionId ?? home);
};

const newSessionTarget = (
  live: LiveSnapshot,
  { projectId }: RouteOf<"new-session">,
): Target | undefined =>
  isLiveProject(live, projectId) ? { kind: "new", projectId } : undefined;

/** The Node's target of a route, or none when the route shows sample data. */
export const targetOf = (
  route: Route | undefined,
  live: LiveSnapshot,
): Target | undefined => {
  if (route === undefined) return undefined;
  switch (route.kind) {
    case "project":
      return managerTarget(live, route);
    // A Project's Session opened at the Workspace's level is the same Session.
    case "loose-session":
    case "session":
      return sessionTarget(live, route.sessionId);
    case "new-session":
      return newSessionTarget(live, route);
    case "agent":
      return agentTarget(live, route);
    case "agents":
    case "goal":
    case "goals":
    case "inbox":
    case "new":
    case "new-loose":
    case "project-routine":
    case "routine":
    case "routines":
    case "settings":
    case "workspace":
      return undefined;
  }
};

/** The Session whose transcript the centre shows for a target, if it has one yet. */
export const transcriptSessionOf = (target: Target | undefined) => {
  if (target?.kind === "session") return target.entry.session;
  return target?.kind === "manager" ? target.manager?.session : undefined;
};

/** The id of the Session whose transcript the centre shows for a target. */
export const transcriptIdOf = (target: Target | undefined) =>
  transcriptSessionOf(target)?.id;
