/**
 * The typed mention index (owner, 25 Nov ~23:30Z): a mention names a person,
 * an Agent, a Team, a Session, a task, a Project or a Workspace, and never
 * what the viewer may not see. No Node source yet: the Node has no server-side mention
 * search, no per-person access and no mention event yet (R-MP4).
 */

import type { Principal, WorkspaceRole } from "../../people";

export type MentionKind =
  "agent" | "person" | "project" | "session" | "task" | "team" | "workspace";

/** The typed prefix: `@` searches every kind (people first), `#` Sessions and tasks, `~` Projects and Workspaces. */
export type MentionTrigger = "#" | "@" | "~";

/** Who may open a Project: every Workspace member (guests need a grant), or its members alone. */
export type ProjectAccess = {
  readonly id: string;
  /** Principal or Team ids with access; for a Workspace-visible Project, the guests let in. */
  readonly memberIds: readonly string[];
  readonly visibility: "private" | "workspace";
};

/** Where an object lives, for the access check: its Workspace, and its Project when it has one. */
export type AccessScope = {
  readonly project?: ProjectAccess;
  readonly workspaceId: string;
};

/** The person looking: their Workspace memberships and the Teams they are in. */
export type Viewer = {
  readonly memberships: readonly {
    readonly role: WorkspaceRole;
    readonly workspaceId: string;
  }[];
  readonly principalId: string;
  readonly teamIds: readonly string[];
};

/** One thing a person can mention. */
export type MentionTarget = {
  /** The route the chip links to. */
  readonly href: string;
  readonly id: string;
  readonly kind: MentionKind;
  readonly label: string;
  /** The face of a person, Agent or Team. */
  readonly principal?: Principal;
  /** The Projects it belongs or links to: the current Project's items rank first. */
  readonly projectIds: readonly string[];
  /** Its place among what the viewer touched last, 0 the newest; absent: not recent. */
  readonly recent?: number;
  readonly scope: AccessScope;
  /** Where it lives, for the result row: "Maia Labs › Pantry". */
  readonly where?: string;
};

export type MentionGroup = {
  readonly kind: MentionKind;
  /** The caps heading: `PEOPLE`. */
  readonly label: string;
  readonly targets: readonly MentionTarget[];
};
