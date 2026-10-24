import assert from "node:assert/strict";
import test from "node:test";

import {
  applySessions,
  type CockpitState,
  combineCockpits,
  emptyPortfolioIndex,
} from "@maiaos/client-core/cockpit";
import { LOCAL_NODE, remoteNodeEntry } from "@maiaos/client-core/node-registry";
import { Result } from "effect";

import { ownerOf } from "./node-view.ts";

type Ids = {
  readonly project: string;
  readonly session: string;
  readonly workspace: string;
};

/** One Node's cockpit state holding a Workspace, its Project and a Session. */
const holding = (nodeId: string, ids: Ids): CockpitState => ({
  attention: [],
  index: applySessions(
    {
      ...emptyPortfolioIndex(nodeId),
      projects: new Map([
        [
          ids.project,
          {
            id: ids.project,
            name: ids.project,
            revision: "1",
            workspaceIds: [ids.workspace],
          },
        ],
      ]),
      workspaces: new Map([
        [
          ids.workspace,
          {
            id: ids.workspace,
            name: ids.workspace,
            projectIds: [ids.project],
            revision: "1",
          },
        ],
      ]),
    },
    [
      {
        createdAt: "2026-10-02T10:00:00.000Z",
        id: ids.session,
        projectId: ids.project,
        revision: "1",
        schemaVersion: 4,
        state: "idle",
        updatedAt: "2026-10-02T10:00:00.000Z",
        workspaceId: ids.workspace,
        workspaceRevision: "1",
      },
    ],
  ),
  partial: false,
  runtimeCoverage: "complete",
  runtimes: new Map(),
  stale: false,
  status: "ready",
  version: 1,
});

const here: Ids = {
  project: "project_a",
  session: "session_a",
  workspace: "workspace_a",
};
const there: Ids = {
  project: "project_b",
  session: "session_b",
  workspace: "workspace_b",
};

const vps = remoteNodeEntry({ host: "deploy@vps.example", name: "vps" });
const owners = [{ node: LOCAL_NODE }, { node: vps }];

const combined = (first: Ids, second: Ids) =>
  combineCockpits([
    { node: LOCAL_NODE, state: holding(LOCAL_NODE.nodeId, first) },
    { node: vps, state: holding(vps.nodeId, second) },
  ]);

/** The Node an action on a Project and a Session goes to, or why none may take it. */
const routedAll = (shown: CockpitState | undefined, ids: Ids) =>
  (["project", "session"] as const).map((kind) => {
    const owner = ownerOf(owners, shown)(kind, ids[kind]);
    return Result.isSuccess(owner)
      ? owner.success.node.nodeId
      : owner.failure.reason;
  });

void test("an action goes to its own Node, one Node's view never refuses, and the combined view refuses a shared or unknown ID", () => {
  const nowhere: Ids = {
    project: "project_gone",
    session: "session_gone",
    workspace: "workspace_gone",
  };
  assert.deepEqual(routedAll(combined(here, there), there), [
    "remote:vps",
    "remote:vps",
  ]);
  assert.deepEqual(routedAll(combined(here, here), here), [
    "ambiguous",
    "ambiguous",
  ]);
  assert.deepEqual(routedAll(combined(here, there), nowhere), [
    "unknown",
    "unknown",
  ]);
  // A bounded one-Node index can lack a Session its Node holds.
  assert.deepEqual(routedAll(holding("local", here), nowhere), [
    "local",
    "local",
  ]);
});

void test("a cockpit that left the list cannot take an action", () => {
  const shown = combined(here, there);
  const owner = ownerOf([{ node: LOCAL_NODE }], shown)(
    "session",
    there.session,
  );
  assert.ok(Result.isFailure(owner));
  assert.equal(owner.failure.reason, "unknown");
});
