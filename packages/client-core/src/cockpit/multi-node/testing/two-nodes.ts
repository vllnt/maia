import { Effect } from "effect";

import { LOCAL_NODE, remoteNodeEntry } from "../../../node-registry/index.js";
import { makeFakeNode } from "../../../testing/fake-node.js";
import type { CockpitState } from "../../controller/index.js";
import {
  loadPortfolioIndex,
  type PortfolioIndex,
} from "../../portfolio/index.js";

/** The second Node of a combined view. */
export const vps = remoteNodeEntry({ host: "deploy@vps.example", name: "vps" });

const id = (value: string) => `${value}_vps`;

const renamed = <TRecord extends { readonly id: string }>(
  records: ReadonlyMap<string, TRecord>,
  links: (record: TRecord) => Partial<TRecord>,
) =>
  new Map(
    [...records.values()].map(
      (record) =>
        [
          id(record.id),
          { ...record, ...links(record), id: id(record.id) },
        ] as const,
    ),
  );

/** Another Node's copy of the fixture, under IDs of its own. */
export const elsewhere = (index: PortfolioIndex): PortfolioIndex => ({
  ...index,
  attention: new Map(
    [...index.attention].map(([sessionId, reason]) => [id(sessionId), reason]),
  ),
  nodeId: vps.nodeId,
  projects: renamed(index.projects, (project) => ({
    workspaceIds: project.workspaceIds.map(id),
  })),
  sessions: renamed(index.sessions, (session) => ({
    projectId: id(session.projectId),
    workspaceId: id(session.workspaceId),
  })),
  workspaces: renamed(index.workspaces, (workspace) => ({
    projectIds: workspace.projectIds.map(id),
  })),
});

/** One Node's cockpit state around an index. */
export const stateOf = (
  index: PortfolioIndex,
  status: CockpitState["status"] = "ready",
): CockpitState => ({
  attention: [],
  ...(status === "error" ? { error: "offline" as const } : {}),
  index,
  partial: false,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status,
  version: 2,
});

/** The local Node's index: two Workspaces with a Project and two Sessions each. */
export const fixtureIndex = Effect.flatMap(
  Effect.sync(() =>
    makeFakeNode({
      projectsPerWorkspace: 1,
      sessionsPerProject: 2,
      workspaces: 2,
    }),
  ),
  (node) => loadPortfolioIndex(node.client, LOCAL_NODE.nodeId),
);
