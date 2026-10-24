import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { LOCAL_NODE, remoteNodeEntry } from "../node-registry/index.js";
import { makeFakeNode } from "../testing/fake-node.js";
import { scriptedClient } from "../testing/scripted-client.js";

import type { CockpitState } from "./cockpit.js";
import { ALL_NODES, combineCockpits, readRemoteNodes } from "./combine.js";
import { loadPortfolioIndex, type PortfolioIndex } from "./portfolio-index.js";
import {
  initialPortfolioList,
  projectPortfolioList,
} from "./portfolio-list.js";

const vps = remoteNodeEntry({ host: "deploy@vps.example", name: "vps" });

const id = (value: string) => `${value}_vps`;

/** Another Node's copy of the fixture, under IDs of its own. */
const elsewhere = (index: PortfolioIndex): PortfolioIndex => {
  return {
    ...index,
    attention: new Map(
      [...index.attention].map(([sessionId, reason]) => [
        id(sessionId),
        reason,
      ]),
    ),
    nodeId: vps.nodeId,
    projects: new Map(
      [...index.projects.values()].map((project) => [
        id(project.id),
        {
          ...project,
          id: id(project.id),
          workspaceIds: project.workspaceIds.map(id),
        },
      ]),
    ),
    sessions: new Map(
      [...index.sessions.values()].map((session) => [
        id(session.id),
        {
          ...session,
          id: id(session.id),
          projectId: id(session.projectId),
          workspaceId: id(session.workspaceId),
        },
      ]),
    ),
    workspaces: new Map(
      [...index.workspaces.values()].map((workspace) => [
        id(workspace.id),
        {
          ...workspace,
          id: id(workspace.id),
          projectIds: workspace.projectIds.map(id),
        },
      ]),
    ),
  };
};

const stateOf = (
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

const fixtureIndex = Effect.flatMap(
  Effect.sync(() =>
    makeFakeNode({
      projectsPerWorkspace: 1,
      sessionsPerProject: 2,
      workspaces: 2,
    }),
  ),
  (node) => loadPortfolioIndex(node.client, LOCAL_NODE.nodeId),
);

void test("the combined view lists every Node's Sessions, each labelled with its Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const combined = combineCockpits([
        { node: LOCAL_NODE, state: stateOf(local) },
        { node: vps, state: stateOf(elsewhere(local)) },
      ]);
      assert.equal(combined.index.nodeId, ALL_NODES);
      assert.equal(combined.index.coverage, "complete");
      assert.equal(combined.index.sessions.size, 8);
      assert.equal(combined.index.projects.size, 4);
      assert.equal(combined.version, 4);
      assert.equal(
        combined.index.sessionNodes?.get("session_0_0_vps")?.nodeId,
        "remote:vps",
      );
      assert.equal(
        combined.index.sessionNodes?.get("session_0_0")?.nodeId,
        "local",
      );
      // Project 0 seeds a failed Session on both Nodes.
      assert.deepEqual(
        combined.attention.map((item) => item.sessionId).toSorted(),
        ["session_0_0", "session_0_0_vps"],
      );
      const all = projectPortfolioList(
        combined.index,
        combined.runtimes,
        initialPortfolioList,
      );
      assert.equal(all.total, 8);
      const onVps = projectPortfolioList(combined.index, combined.runtimes, {
        ...initialPortfolioList,
        text: "vps",
      });
      assert.equal(onVps.total, 4);
      assert.ok(onVps.rows.every((row) => row.node === "vps"));
      const single = projectPortfolioList(
        local,
        new Map(),
        initialPortfolioList,
      );
      assert.ok(single.rows.every((row) => row.node === undefined));
    }),
  ));

void test("a repeated ID keeps the first Node's record and marks the view truncated", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const combined = combineCockpits([
        { node: LOCAL_NODE, state: stateOf(local) },
        { node: vps, state: stateOf(local) },
      ]);
      assert.equal(combined.index.coverage, "truncated");
      assert.equal(combined.index.sessions.size, 4);
      assert.ok(
        [...(combined.index.sessionNodes?.values() ?? [])].every(
          (node) => node === LOCAL_NODE,
        ),
      );
    }),
  ));

void test("the combined status is ready once any Node answered", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const status = (
        statuses: readonly CockpitState["status"][],
      ): Pick<CockpitState, "error" | "status"> => {
        const { error, status: combined } = combineCockpits(
          statuses.map((value, position) => ({
            node: position === 0 ? LOCAL_NODE : vps,
            state: stateOf(position === 0 ? local : elsewhere(local), value),
          })),
        );
        return { ...(error === undefined ? {} : { error }), status: combined };
      };
      assert.deepEqual(status(["error", "ready"]), { status: "ready" });
      assert.deepEqual(status(["error", "loading"]), { status: "loading" });
      assert.deepEqual(status(["error", "error"]), {
        error: "offline",
        status: "error",
      });
    }),
  ));

void test("the combined view is stale or partial when any Node is, and still ready", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const flags = (
        down: Partial<Pick<CockpitState, "partial" | "stale">>,
      ) => {
        const { partial, stale, status } = combineCockpits([
          { node: LOCAL_NODE, state: stateOf(local) },
          {
            node: vps,
            state: { ...stateOf(elsewhere(local), "error"), ...down },
          },
        ]);
        return [partial, stale, status];
      };
      assert.deepEqual(flags({}), [false, false, "ready"]);
      assert.deepEqual(flags({ stale: true }), [false, true, "ready"]);
      assert.deepEqual(flags({ partial: true }), [true, false, "ready"]);
    }),
  ));

const at = "2026-10-02T00:00:00.000Z";
const registered = (name: string, state: string) => ({
  createdAt: at,
  executors: [],
  host: `deploy@${name}.example`,
  launcherPath: `/home/deploy/.maia/profiles/default/bridge`,
  name,
  profile: "default",
  revision: "2",
  root: "/home/deploy/.maia",
  schemaVersion: "maia.remote-node/v1",
  state,
  unitName: "maia-node-default.service",
  updatedAt: at,
});

void test("registered remote Nodes come from node.remote.list, removed ones left out", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const methods: string[] = [];
      const client = scriptedClient((request) =>
        Effect.sync(() => {
          methods.push(request.method);
          return {
            method: "node.remote.list",
            nodes: [
              registered("vps", "ready"),
              registered("lab", "install_failed"),
              registered("old", "removed"),
            ],
          };
        }),
      );
      const nodes = yield* readRemoteNodes(client);
      assert.deepEqual(methods, ["node.remote.list"]);
      assert.deepEqual(nodes, [
        { host: "deploy@vps.example", name: "vps", state: "ready" },
        { host: "deploy@lab.example", name: "lab", state: "install_failed" },
      ]);
    }),
  ));
