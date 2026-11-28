import type { Principal } from "../../people";

/** Where a member stands: in, holding an invite they have not accepted, locked out, or turned away. */
export type MemberState = "active" | "invited" | "revoked" | "suspended";

/**
 * One row of Members: a principal of the Workspace with what the roster does
 * not hold. No Node source yet: the Node cannot tell people apart yet, so no field
 * here has an SDK source (runtime ask R-MP1).
 */
export type Member = {
  /** The address an invite went to; an invited person has no name yet. */
  readonly email?: string;
  readonly invitedAt?: string;
  readonly lastActiveAt?: string;
  /** The person who answers for an Agent. */
  readonly ownerId?: string;
  readonly principal: Principal;
  readonly state: MemberState;
};

/**
 * The records the access pages show: no Node offers them yet (G07), so the
 * pages take them from their caller.
 */
export type AccessRecords = {
  readonly members: readonly Member[];
  /** The clock the relative times read, in milliseconds. */
  readonly now: number;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly teams: readonly Team[];
  readonly viewerId: string;
};

/** A group of people and Agents that a role or a Project can name at once. */
export type Team = {
  readonly id: string;
  readonly memberIds: readonly string[];
  readonly name: string;
  /** What the team works on, in one line. */
  readonly note?: string;
};
