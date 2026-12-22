/**
 * Whether a viewer may see an object, from the roles and memberships of
 * the rosters. The Node has no per-person access yet (R-MP3); this pure
 * check keeps a hidden object out of every mention list and turns a chip the
 * viewer lost access to into "Restricted". It filters what the page shows
 * of data the Node already returned, and nothing else: no read, write or
 * grant waits on it, and the Node decides what a viewer may reach.
 */

import type { Roster, WorkspaceRole } from "../../people";

import type { AccessScope, Viewer } from "./model";

/** The viewer's role in a Workspace, or `undefined` when they are not a member. */
export const roleIn = (
  viewer: Viewer,
  workspaceId: string,
): undefined | WorkspaceRole =>
  viewer.memberships.find(
    (membership) => membership.workspaceId === workspaceId,
  )?.role;

/**
 * The rules, in order: a non-member sees nothing in a Workspace; the owner
 * sees everything in it; a private Project is open to its members (people or
 * their Teams) alone; a Workspace-visible Project is open to every member
 * except guests, who need a grant.
 */
export const canSee = (viewer: Viewer, scope: AccessScope): boolean => {
  const role = roleIn(viewer, scope.workspaceId);
  if (role === undefined) return false;
  if (role === "owner" || scope.project === undefined) return true;
  const granted = scope.project.memberIds.some(
    (id) => id === viewer.principalId || viewer.teamIds.includes(id),
  );
  if (scope.project.visibility === "private") return granted;
  return role !== "guest" || granted;
};

/** A viewer from the rosters: their role and Teams in each Workspace a roster stands for. */
export const viewerOf = (
  principalId: string,
  rosters: readonly Roster[],
): Viewer => {
  return {
    memberships: rosters.flatMap((roster) => {
      const role = roster.principals.find(({ id }) => id === principalId)?.role;
      return role === undefined
        ? []
        : [{ role, workspaceId: roster.workspaceId }];
    }),
    principalId,
    teamIds: rosters.flatMap((roster) =>
      roster.principals
        .filter(
          ({ kind, memberIds }) =>
            kind === "team" && (memberIds ?? []).includes(principalId),
        )
        .map(({ id }) => id),
    ),
  };
};
