import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Result } from "effect";

import { LOCAL_NODE } from "../node-registry/index.js";

import { combineCockpits } from "./combine.js";
import type { PortfolioIndex } from "./portfolio-index.js";
import { nodeIdOf, type RouteKind } from "./routing.js";
import { elsewhere, fixtureIndex, stateOf, vps } from "./testing/two-nodes.js";

const KINDS: readonly RouteKind[] = ["project", "session"];

/** The first Project and Session ID of an index. */
const firstIds = (index: PortfolioIndex): Record<RouteKind, string> => ({
  project: [...index.projects.keys()][0] ?? "",
  session: [...index.sessions.keys()][0] ?? "",
});

/** The Node an action goes to, or the reason none may take it. */
const routed = (index: PortfolioIndex, kind: RouteKind, id: string) => {
  const result = nodeIdOf(index, kind, id);
  return Result.isSuccess(result) ? result.success : result.failure.reason;
};

/** Where an action on each kind of target goes, Project first. */
const routedAll = (index: PortfolioIndex, ids: Record<RouteKind, string>) =>
  KINDS.map((kind) => routed(index, kind, ids[kind]));

const combined = (first: PortfolioIndex, second: PortfolioIndex) =>
  combineCockpits([
    { node: LOCAL_NODE, state: stateOf(first) },
    { node: vps, state: stateOf(second) },
  ]).index;

void test("a Project and a Session each route to the one Node that holds them", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const remote = elsewhere(local);
      const view = combined(local, remote);
      assert.deepEqual(routedAll(view, firstIds(local)), ["local", "local"]);
      assert.deepEqual(routedAll(view, firstIds(remote)), [
        "remote:vps",
        "remote:vps",
      ]);
    }),
  ));

void test("one Node's view routes its own records to itself", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      assert.deepEqual(routedAll(local, firstIds(local)), ["local", "local"]);
    }),
  ));

const nothing = { project: "not_a_known_id", session: "not_a_known_id" };

void test("one Node's view routes a target its bounded index lacks to that Node", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      // A cut read leaves out Sessions the Node holds: one attention names, one the index has not read yet.
      const bounded: PortfolioIndex = { ...local, coverage: "truncated" };
      assert.deepEqual(routedAll(bounded, nothing), ["local", "local"]);
      assert.deepEqual(routedAll(elsewhere(bounded), nothing), [
        "remote:vps",
        "remote:vps",
      ]);
    }),
  ));

void test("an unknown target is refused in the combined view, whatever its kind", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const remote = elsewhere(local);
      const unknown = ["unknown", "unknown"];
      assert.deepEqual(routedAll(combined(local, remote), nothing), unknown);
      // A Session's ID is not a Project's: each kind has its own records.
      assert.equal(
        routed(combined(local, remote), "project", firstIds(local).session),
        "unknown",
      );
      // A Node whose cockpit has not answered holds no records, so nothing routes to it.
      assert.equal(
        routed(
          combineCockpits([{ node: vps, state: stateOf(remote) }]).index,
          "session",
          firstIds(local).session,
        ),
        "unknown",
      );
    }),
  ));

void test("the same Project and Session ID on two Nodes is refused, naming the target", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const view = combined(local, { ...local, nodeId: vps.nodeId });
      assert.deepEqual(routedAll(view, firstIds(local)), [
        "ambiguous",
        "ambiguous",
      ]);
      const refused = nodeIdOf(view, "session", firstIds(local).session);
      assert.ok(Result.isFailure(refused));
      assert.deepEqual(
        [refused.failure.kind, refused.failure.id],
        ["session", firstIds(local).session],
      );
    }),
  ));

void test("one repeated ID refuses only that target; the rest still route", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const remote = elsewhere(local);
      const [repeated, other] = [...local.sessions.keys()];
      const record = local.sessions.get(repeated ?? "");
      assert.ok(repeated !== undefined && other !== undefined);
      assert.ok(record !== undefined);
      const view = combined(local, {
        ...remote,
        sessions: new Map([...remote.sessions, [repeated, record]]),
      });
      assert.equal(routed(view, "session", repeated), "ambiguous");
      assert.equal(view.sessions.get(repeated), record);
      assert.equal(routed(view, "session", other), "local");
      assert.equal(routed(view, "project", firstIds(local).project), "local");
      assert.equal(
        routed(view, "session", firstIds(remote).session),
        "remote:vps",
      );
    }),
  ));

void test("an ID two Nodes held routes to the remaining Node once the other leaves", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      const same = { ...local, nodeId: vps.nodeId };
      const ids = firstIds(local);
      assert.deepEqual(routedAll(combined(local, same), ids), [
        "ambiguous",
        "ambiguous",
      ]);
      const only = (node: typeof vps, index: PortfolioIndex) =>
        combineCockpits([{ node, state: stateOf(index) }]).index;
      assert.deepEqual(routedAll(only(LOCAL_NODE, local), ids), [
        "local",
        "local",
      ]);
      assert.deepEqual(routedAll(only(vps, same), ids), [
        "remote:vps",
        "remote:vps",
      ]);
    }),
  ));
