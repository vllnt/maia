import type { WorkspaceRole } from "../../../people";
import { countText } from "../..";

import { type Permission, PERMISSIONS } from "./permissions";

import { type Member, ROLES } from "..";

/** The grants of every role: one `role:permission` key for each permission that is on. */
export type Grants = ReadonlySet<string>;

export const keyOf = (role: WorkspaceRole, permissionId: string): string =>
  `${role}:${permissionId}`;

/** What the default roles hold. */
export const initialGrants = (): Grants =>
  new Set(
    PERMISSIONS.flatMap(({ id, roles }) =>
      roles.map((role) => keyOf(role, id)),
    ),
  );

export const isGranted = (
  grants: Grants,
  role: WorkspaceRole,
  permissionId: string,
): boolean => grants.has(keyOf(role, permissionId));

/** The owner role is always on: a Workspace keeps one role that can do anything. */
export const isLocked = (role: WorkspaceRole): boolean => role === "owner";

/** The grants with one cell flipped; the owner's cells never flip. */
export const toggleGrant = (
  grants: Grants,
  role: WorkspaceRole,
  permissionId: string,
): Grants => {
  if (isLocked(role)) return grants;
  const key = keyOf(role, permissionId);
  return new Set(
    grants.has(key)
      ? [...grants].filter((held) => held !== key)
      : [...grants, key],
  );
};

export type Change = {
  readonly granted: boolean;
  readonly permission: Permission;
  readonly role: WorkspaceRole;
};

/** The cells that differ between the saved grants and the draft, by role then by row. */
export const changesOf = (saved: Grants, draft: Grants): readonly Change[] =>
  ROLES.flatMap((role) =>
    PERMISSIONS.filter(
      ({ id }) => isGranted(saved, role, id) !== isGranted(draft, role, id),
    ).map((permission) => ({
      granted: isGranted(draft, role, permission.id),
      permission,
      role,
    })),
  );

export type Holders = { readonly agents: number; readonly people: number };

/** Who holds a role now: active people and Agents; a suspended person holds none. */
export const holdersOf = (
  role: WorkspaceRole,
  members: readonly Member[],
): Holders => {
  const active = members.filter(
    ({ principal, state }) => state === "active" && principal.role === role,
  );
  return {
    agents: active.filter(({ principal }) => principal.kind === "agent").length,
    people: active.filter(({ principal }) => principal.kind === "person")
      .length,
  };
};

/** The holders of a role as words, one line each: `4 people`, `5 Agents`. */
export const holdersLines = (
  role: WorkspaceRole,
  members: readonly Member[],
): readonly string[] => {
  const { agents, people } = holdersOf(role, members);
  return [
    countText(people, "person", "people"),
    ...(agents === 0 ? [] : [countText(agents, "Agent", "Agents")]),
  ];
};

/** What a save reaches: who holds a role the change touches. */
export const impactOf = (
  changes: readonly Change[],
  members: readonly Member[],
): {
  readonly agents: number;
  readonly people: number;
  readonly roles: number;
} => {
  const roles = [...new Set(changes.map(({ role }) => role))];
  const holders = roles.map((role) => holdersOf(role, members));
  return {
    agents: holders.reduce((sum, { agents }) => sum + agents, 0),
    people: holders.reduce((sum, { people }) => sum + people, 0),
    roles: roles.length,
  };
};

/** The sentence before a save: the count of people and Agents the change reaches. */
export const impactText = (
  changes: readonly Change[],
  members: readonly Member[],
): string => {
  const { agents, people, roles } = impactOf(changes, members);
  const reach = `${countText(people, "person", "people")} and ${countText(agents, "Agent", "Agents")}`;
  const size = `${countText(changes.length, "permission change", "permission changes")} on ${countText(roles, "role", "roles")}`;
  return `This changes access for ${reach}. ${size}.`;
};
