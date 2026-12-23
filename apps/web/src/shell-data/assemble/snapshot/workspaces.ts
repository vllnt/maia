import {
  DEFAULT_WORKSPACE_ID,
  DEFAULT_WORKSPACE_NAME,
  pathOf,
  type Route,
} from "../../../preview-shell";

import type { LiveContainer, LiveSnapshot } from "./snapshot";

const projectIdsOf = (live: LiveSnapshot) => live.projects.map(({ id }) => id);

/**
 * The Workspaces the switcher lists, with the Projects each holds: the
 * Node's containers, then the one Workspace standing for the Node when a
 * Project belongs to none of them or the Node has no container; while the
 * Node refuses its index, the stand-in says so, never naming a Workspace.
 */
export const workspacesOf = (live: LiveSnapshot): readonly LiveContainer[] => {
  const containers = live.containers ?? [];
  const placed = new Set(containers.flatMap(({ projectIds }) => projectIds));
  const loose = projectIdsOf(live).filter((id) => !placed.has(id));
  return containers.length > 0 && loose.length === 0
    ? containers
    : [
        ...containers,
        {
          id: DEFAULT_WORKSPACE_ID,
          name:
            live.containers === undefined
              ? "Workspaces not readable"
              : DEFAULT_WORKSPACE_NAME,
          projectIds: loose,
        },
      ];
};

/**
 * When `route` sits on the stand-in Workspace (`DEFAULT_WORKSPACE_ID`) and
 * the Node's real Workspaces no longer leave room for it (once
 * `container.index.list` answers after a first read or every Project joins a
 * Workspace), the path on the real Workspace to replace it with.
 */
export const standInPathOf = (
  live: LiveSnapshot,
  route: Route | undefined,
): string | undefined => {
  if (
    route === undefined ||
    !("workspaceId" in route) ||
    route.workspaceId !== DEFAULT_WORKSPACE_ID
  )
    return;
  const workspaces = workspacesOf(live);
  if (workspaces.some(({ id }) => id === DEFAULT_WORKSPACE_ID)) return;
  const target =
    ("projectId" in route
      ? workspaces.find(({ projectIds }) =>
          projectIds.includes(route.projectId),
        )?.id
      : undefined) ?? workspaces[0]?.id;
  return target === undefined
    ? undefined
    : pathOf({ ...route, workspaceId: target });
};

/** The Projects of one Workspace; none for a Workspace the Node does not have. */
export const projectsIn = (live: LiveSnapshot, workspaceId: string) => {
  const ids = new Set(
    workspacesOf(live).find(({ id }) => id === workspaceId)?.projectIds ?? [],
  );
  return live.projects.filter(({ id }) => ids.has(id));
};

export const firstWorkspace = (live: LiveSnapshot) =>
  workspacesOf(live)[0]?.id ?? DEFAULT_WORKSPACE_ID;
