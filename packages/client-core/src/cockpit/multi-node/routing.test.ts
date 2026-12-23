import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Result } from "effect";

import { LOCAL_NODE } from "../../node-registry/index.js";
import type { PortfolioIndex } from "../portfolio/index.js";

import { combineCockpits } from "./combine.js";
import { holderAmong, nodeIdOf, type RouteKind } from "./routing.js";
import { elsewhere, fixtureIndex, stateOf, vps } from "./testing/two-nodes.js";

/** The kinds a portfolio index holds; it keeps no Routines. */
const KINDS = ["project", "session"] as const satisfies readonly RouteKind[];
type IndexedKind = (typeof KINDS)[number];

/** The first Project and Session ID of an index. */
const firstIds = (index: PortfolioIndex): Record<IndexedKind, string> => ({
  project: [...index.projects.keys()][0] ?? "",
  session: [...index.sessions.keys()][0] ?? "",
});

/** The Node an action goes to, or the reason none may take it. */
const routed = (index: PortfolioIndex, kind: RouteKind, id: string) => {
  const result = nodeIdOf(index, kind, id);
  return Result.isSuccess(result) ? result.success : result.failure.reason;
};

/** Where an action on each kind of target goes, Project first. */
const routedAll = (index: PortfolioIndex, ids: Record<IndexedKind, string>) =>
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

/** Where a live-routed action goes, or why no Node takes it and which Nodes say so. */
const held = (
  states: Readonly<Record<string, "absent" | "holds" | "unavailable">>,
) => {
  const result = holderAmong(
    "routine",
    "routine_01",
    Object.entries(states).map(([node, state]) => ({ node, state })),
  );
  return Result.isSuccess(result)
    ? result.success
    : { nodes: result.failure.nodes, reason: result.failure.reason };
};

void test("asked live, an ID routes to its one holder and is never guessed", () => {
  assert.equal(held({ alpha: "holds", local: "absent" }), "alpha");
  assert.deepEqual(held({ alpha: "holds", beta: "holds", local: "absent" }), {
    nodes: ["alpha", "beta"],
    reason: "ambiguous",
  });
  assert.deepEqual(held({ alpha: "absent", local: "absent" }), {
    nodes: undefined,
    reason: "unknown",
  });
});

void test("asked live, a Node that did not answer could hold the ID, so nothing routes", () => {
  assert.deepEqual(
    held({ alpha: "holds", beta: "unavailable", gamma: "unavailable" }),
    { nodes: ["beta", "gamma"], reason: "unavailable" },
  );
  assert.deepEqual(
    held({ alpha: "holds", beta: "holds", gamma: "unavailable" }),
    {
      nodes: ["alpha", "beta"],
      reason: "ambiguous",
    },
  );
});

void test("a portfolio index keeps no Routines: the combined view refuses one, a single Node takes it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const local = yield* fixtureIndex;
      assert.equal(
        routed(combined(local, local), "routine", "routine_01"),
        "unknown",
      );
      assert.equal(routed(local, "routine", "routine_01"), "local");
    }),
  ));
