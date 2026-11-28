import type { WorkspaceRole } from "../../people";

/** The roles of a Workspace from most to least access: the columns of the roles grid. */
export const ROLES: readonly WorkspaceRole[] = [
  "owner",
  "admin",
  "member",
  "viewer",
  "guest",
];

/** The roles an invite may give: an owner makes a new owner, not an invite. */
export const INVITE_ROLES: readonly WorkspaceRole[] = ROLES.filter(
  (role) => role !== "owner",
);

export const ROLE_LABEL: Readonly<Record<WorkspaceRole, string>> = {
  admin: "Admin",
  guest: "Guest",
  member: "Member",
  owner: "Owner",
  viewer: "Viewer",
};

/** What a role grants in one sentence, for the invite dialog and the role menus. */
export const ROLE_SENTENCE: Readonly<Record<WorkspaceRole, string>> = {
  admin: "Manages members, Projects and settings; cannot change the owners.",
  guest: "Works in the Projects shared with them and sees nothing else.",
  member: "Works in the Projects they belong to and starts Sessions.",
  owner: "Full control, including security, billing and who else is an owner.",
  viewer: "Reads Projects and Sessions; cannot start or steer work.",
};

/** The role a form value names; none for a value that is not a role. */
export const roleOf = (value: string): undefined | WorkspaceRole =>
  ROLES.find((role) => role === value);
