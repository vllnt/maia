/**
 * The principals the shell knows of. The Node tells no people apart yet:
 * every browser session acts as its one operator, so the roster holds that
 * operator ("You") and the Agents the Node listed. No person, Team or
 * presence comes from anywhere else.
 */

import type { AgentRow } from "../..";
import type { Principal, Roster } from "../model";

/** The operator the browser signs in as: the Node's local actor. */
export const VIEWER_ID = "actor_local_user";

const VIEWER: Principal = {
  id: VIEWER_ID,
  initials: "Y",
  kind: "person",
  name: "You",
  presence: "here",
  role: "owner",
};

const initialsOf = (name: string) =>
  name
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");

/** An Agent as a principal: here while it works or waits on someone. */
export const agentPrincipalOf = (agent: AgentRow): Principal => {
  const state = agent.state ?? "idle";
  return {
    agentState: state,
    ...(state === "working" ? { doing: "Working in its home Session" } : {}),
    ...(state === "needs-you" ? { doing: "Waiting for an answer" } : {}),
    id: agent.id,
    initials: agent.avatar?.initial ?? initialsOf(agent.name),
    kind: "agent",
    name: agent.name,
    presence: state === "idle" ? "away" : "here",
    role: "member",
    ...(agent.about === undefined ? {} : { title: agent.about }),
  };
};

/** A Workspace's roster: the operator, and the Agents given. */
export const rosterOf = (
  workspaceId: string,
  agents: readonly AgentRow[] = [],
): Roster => ({
  principals: [VIEWER, ...agents.map(agentPrincipalOf)],
  viewerId: VIEWER_ID,
  workspaceId,
});

/** One principal of a roster by id. */
export const principalOf = (roster: Roster, id: string) =>
  roster.principals.find((principal) => principal.id === id);
