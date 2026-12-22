/**
 * The principals of a Workspace as the preview shows them: people, Agents
 * and Teams. No Node source yet: the Node cannot tell people apart yet (every
 * browser session acts as the one operator), so no field here has an SDK
 * source. Runtime ask: `runtime-asks/R-MP1-person-principals.md`.
 */

import type { AgentState } from "../..";

export type PrincipalKind = "agent" | "person" | "team";

/** Whether a principal is around: here now, away (idle), or offline. */
export type Presence = "away" | "here" | "offline";

/** What a principal may do in a Workspace (D-180: roles decide who confirms). */
export type WorkspaceRole = "admin" | "guest" | "member" | "owner" | "viewer";

export type Principal = {
  /** An Agent's live state from its home Session; people and Teams have none. */
  readonly agentState?: AgentState;
  /** What the principal does now, for the Here now list: "Viewing the Pantry chat". */
  readonly doing?: string;
  readonly id: string;
  /** One or two letters on the avatar. */
  readonly initials: string;
  readonly kind: PrincipalKind;
  /** A Team's members, by principal id. */
  readonly memberIds?: readonly string[];
  readonly name: string;
  readonly presence: Presence;
  /** A person's or an Agent's Workspace role; a Team has none. */
  readonly role?: WorkspaceRole;
  /** One quiet line under the name: a job for a person, what an Agent does. */
  readonly title?: string;
};

/** A Workspace's principals and the one the preview signs in as. */
export type Roster = {
  readonly principals: readonly Principal[];
  /** The signed-in person ("you"): a sample until the Node has a whoami for people. */
  readonly viewerId: string;
  readonly workspaceId: string;
};
