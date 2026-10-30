import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Result } from "effect";

import { LOCAL_NODE } from "../node-registry/index.js";
import { scriptedClient } from "../testing/scripted-client.js";

import type { CockpitState } from "./cockpit.js";
import {
  ALL_NODES,
  combineCockpits,
  combinePages,
  readRemoteNodes,
} from "./combine.js";
import type { PortfolioIndex } from "./portfolio-index.js";
import {
  initialPortfolioList,
  projectPortfolioList,
} from "./portfolio-list.js";
import { elsewhere, fixtureIndex, stateOf, vps } from "./testing/two-nodes.js";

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
      // Projects carry their Node the same way, one entry per record.
      assert.equal(combined.index.projectNodes?.size, 4);
      assert.equal(
        combined.index.projectNodes?.get("project_0_vps")?.nodeId,
        "remote:vps",
      );
      assert.equal(
        combined.index.projectNodes?.get("project_0")?.nodeId,
        "local",
      );
      assert.equal(combined.index.shared?.sessions.size, 0);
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

void test("a repeated ID keeps the first Node's record, marks the view truncated and lists the ID as shared", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const other: PortfolioIndex = {
        ...local,
        nodeId: vps.nodeId,
        projects: new Map(
          [...local.projects].map(([id, project]) => [
            id,
            { ...project, name: "Another Node's copy" },
          ]),
        ),
      };
      const combined = combineCockpits([
        { node: LOCAL_NODE, state: stateOf(local) },
        { node: vps, state: stateOf(other) },
      ]);
      assert.equal(combined.index.coverage, "truncated");
      assert.equal(combined.index.sessions.size, 4);
      assert.deepEqual(combined.index.projects, local.projects);
      [combined.index.projectNodes, combined.index.sessionNodes].forEach(
        (nodes) => {
          assert.ok(
            [...(nodes?.values() ?? [])].every((node) => node === LOCAL_NODE),
          );
        },
      );
      assert.deepEqual(combined.index.shared, {
        projects: new Set(local.projects.keys()),
        sessions: new Set(local.sessions.keys()),
      });
    }),
  ));

void test("a repeated Workspace ID alone marks the view truncated and keeps the first record", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const remote = elsewhere(local);
      const [id, workspace] = [...local.workspaces][0] ?? [];
      assert.ok(id !== undefined && workspace !== undefined);
      const combined = combineCockpits([
        { node: LOCAL_NODE, state: stateOf(local) },
        {
          node: vps,
          state: stateOf({
            ...remote,
            workspaces: new Map([
              ...remote.workspaces,
              [id, { ...workspace, name: "Another Node's copy" }],
            ]),
          }),
        },
      ]);
      assert.equal(combined.index.coverage, "truncated");
      assert.equal(combined.index.workspaces.get(id), workspace);
      // Each Node's own Workspaces, with the repeated one counted once.
      assert.equal(
        combined.index.workspaces.size,
        local.workspaces.size + remote.workspaces.size,
      );
      assert.equal(combined.index.shared?.sessions.size, 0);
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
        {
          host: "deploy@vps.example",
          launcherPath: "/home/deploy/.maia/profiles/default/bridge",
          name: "vps",
          profile: "default",
          state: "ready",
        },
        {
          host: "deploy@lab.example",
          launcherPath: "/home/deploy/.maia/profiles/default/bridge",
          name: "lab",
          profile: "default",
          state: "install_failed",
        },
      ]);
    }),
  ));

void test("a merged list labels each row and each Node's next page or failure with its Node", () => {
  const failure = { code: "node_unavailable", message: "Node beta is down." };
  assert.deepEqual(
    combinePages([
      {
        node: "local",
        page: Result.succeed({ items: [{ id: "routine_01" }] }),
      },
      {
        node: "alpha",
        page: Result.succeed({
          items: [{ id: "routine_01" }, { id: "routine_02" }],
          nextCursor: "cursor_2",
        }),
      },
      { node: "beta", page: Result.fail(failure) },
    ]),
    {
      items: [
        { id: "routine_01", node: "local" },
        { id: "routine_01", node: "alpha" },
        { id: "routine_02", node: "alpha" },
      ],
      nodes: [
        { node: "local" },
        { nextCursor: "cursor_2", node: "alpha" },
        { error: failure, node: "beta" },
      ],
    },
  );
});
