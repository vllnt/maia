import type { WorkspaceRole } from "../../../people";

export type Permission = {
  readonly id: string;
  readonly label: string;
  /** The roles that hold it by default. */
  readonly roles: readonly WorkspaceRole[];
};

export type PermissionGroup = {
  readonly id: string;
  readonly permissions: readonly Permission[];
  readonly title: string;
};

const OWNER: readonly WorkspaceRole[] = ["owner"];
const ADMIN_UP: readonly WorkspaceRole[] = ["owner", "admin"];
const MEMBER_UP: readonly WorkspaceRole[] = ["owner", "admin", "member"];
const VIEWER_UP: readonly WorkspaceRole[] = [
  "owner",
  "admin",
  "member",
  "viewer",
];

/**
 * What each role may do, grouped by area, as the Roles page's list. Sample
 * data: the Node has no roles for people yet (runtime ask R-MP1). The last
 * group is D-180: the role decides who confirms.
 */
export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  {
    id: "workspace",
    permissions: [
      {
        id: "workspace-view",
        label: "See Workspace settings",
        roles: VIEWER_UP,
      },
      {
        id: "workspace-edit",
        label: "Change Workspace settings",
        roles: ADMIN_UP,
      },
    ],
    title: "Workspace",
  },
  {
    id: "projects",
    permissions: [
      { id: "projects-create", label: "Create Projects", roles: MEMBER_UP },
      { id: "projects-archive", label: "Archive Projects", roles: ADMIN_UP },
      {
        id: "projects-share",
        label: "Share a Project with a team or a guest",
        roles: ADMIN_UP,
      },
    ],
    title: "Projects",
  },
  {
    id: "goals",
    permissions: [
      { id: "goals-edit", label: "Create and edit tasks", roles: MEMBER_UP },
    ],
    title: "Tasks",
  },
  {
    id: "sessions",
    permissions: [
      { id: "sessions-start", label: "Start a Session", roles: MEMBER_UP },
      {
        id: "sessions-steer",
        label: "Steer a running Session",
        roles: MEMBER_UP,
      },
      { id: "sessions-stop", label: "Stop a Session", roles: MEMBER_UP },
    ],
    title: "Sessions",
  },
  {
    id: "agents",
    permissions: [
      { id: "agents-create", label: "Create Agents", roles: MEMBER_UP },
      { id: "agents-role", label: "Change an Agent's role", roles: ADMIN_UP },
      {
        id: "agents-link",
        label: "Link an Agent to a Project",
        roles: MEMBER_UP,
      },
      { id: "agents-host", label: "Run an Agent on a host", roles: ADMIN_UP },
    ],
    title: "Agents",
  },
  {
    id: "routines",
    permissions: [
      {
        id: "routines-edit",
        label: "Create and edit Routines",
        roles: MEMBER_UP,
      },
    ],
    title: "Routines",
  },
  {
    id: "members",
    permissions: [
      { id: "members-invite", label: "Invite people", roles: ADMIN_UP },
      { id: "members-suspend", label: "Suspend people", roles: ADMIN_UP },
      {
        id: "members-role",
        label: "Change the role of a person",
        roles: ADMIN_UP,
      },
    ],
    title: "Members",
  },
  {
    id: "security",
    permissions: [
      {
        id: "security-policy",
        label: "Change the sign-in policy",
        roles: OWNER,
      },
      { id: "audit-read", label: "Read the audit log", roles: ADMIN_UP },
    ],
    title: "Security",
  },
  {
    id: "billing",
    permissions: [
      { id: "usage-read", label: "See usage and cost", roles: ADMIN_UP },
      { id: "billing-limits", label: "Change spending limits", roles: OWNER },
    ],
    title: "Billing",
  },
  {
    id: "confirm",
    permissions: [
      {
        id: "confirm-spend",
        label: "Confirm spending over the limit",
        roles: OWNER,
      },
      {
        id: "confirm-archive",
        label: "Confirm an archive or a revoke",
        roles: ADMIN_UP,
      },
      {
        id: "confirm-access",
        label: "Confirm a role or access change",
        roles: ADMIN_UP,
      },
      {
        id: "confirm-host",
        label: "Confirm an action on a host",
        roles: ADMIN_UP,
      },
      {
        id: "confirm-send",
        label: "Confirm a message sent outside the Workspace",
        roles: MEMBER_UP,
      },
    ],
    title: "Who may confirm",
  },
];

export const PERMISSIONS: readonly Permission[] = PERMISSION_GROUPS.flatMap(
  ({ permissions }) => permissions,
);
