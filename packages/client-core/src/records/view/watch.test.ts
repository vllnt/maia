import assert from "node:assert/strict";
import test from "node:test";

import type { NodeChange } from "@maiaos/sdk";
import { Effect, Fiber, Layer, Queue, Stream } from "effect";

import { NodeChanges, PresentationError } from "../../presentation/index.js";
import {
  advance,
  agentId,
  available,
  changesLayer,
  loadedAgents,
  makeAgent,
  makeRecordsNode,
  type RecordsNode,
  run,
  seedAgents,
} from "../testing/records-node.js";

const changed = (id: string, revision: string, type = "agent"): NodeChange => ({
  aggregateTypes: [type],
  changed: [{ id, revision, type }],
  kind: "records",
});

const follow = (
  view: { readonly watch: Effect.Effect<void, never, NodeChanges> },
  changes: Layer.Layer<NodeChanges>,
) => Effect.forkChild(view.watch.pipe(Effect.provide(changes)));

/** A change feed that fails its first `failures` subscriptions, then stays quiet. */
const flaky = (watched: string[], failures: number) =>
  Layer.succeed(NodeChanges, {
    watch: (instanceId) => {
      watched.push(instanceId);
      return watched.length <= failures
        ? Stream.fail(new PresentationError("offline"))
        : Stream.never;
    },
  });

const calls = (node: RecordsNode, method: string) =>
  node.calls.filter((call) => call.method === method);

const showsOf = (node: RecordsNode) =>
  calls(node, "agents.show").map(({ parameters }) => parameters);

void test("rereads each changed Agent once per burst and ignores other aggregates", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.agents.set(agentId(1), makeAgent(1, "2"));
      yield* Queue.offerAll(queue, [
        changed("session_one", "5", "session"),
        changed(agentId(1), "2"),
        changed(agentId(1), "2"),
      ]);
      yield* advance(300);
      const state = available(
        yield* states.next(
          (next) =>
            next.capability === "available" &&
            next.records.some(({ revision }) => revision === "2"),
        ),
      );
      assert.equal(state.reloaded, undefined);
      assert.deepEqual(showsOf(node), [{ agentId: agentId(1) }]);
      assert.equal(calls(node, "agents.list").length, 1);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("skips a record whose revision the view already holds", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  node.agents.set(agentId(1), makeAgent(1, "3"));
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.agents.set(agentId(2), makeAgent(2));
      yield* Queue.offerAll(queue, [
        changed(agentId(1), "3"),
        changed(agentId(1), "2"),
        changed(agentId(2), "1"),
      ]);
      yield* advance(300);
      yield* states.next(
        (next) => next.capability === "available" && next.records.length === 2,
      );
      assert.deepEqual(showsOf(node), [{ agentId: agentId(2) }]);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a resync reads the list again and says why, and a later change keeps the notice", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.agents.set(agentId(2), makeAgent(2));
      yield* Queue.offer(queue, { kind: "resync" });
      yield* advance(300);
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(reloaded.reloadReason, "resync");
      assert.equal(reloaded.records.length, 2);
      yield* advance(500);
      node.agents.set(agentId(2), makeAgent(2, "2"));
      yield* Queue.offer(queue, changed(agentId(2), "2"));
      yield* advance(300);
      const next = available(
        yield* states.next(
          (state) =>
            state.capability === "available" &&
            state.records.some(({ revision }) => revision === "2"),
        ),
      );
      assert.equal(next.reloaded, true);
      assert.equal(next.reloadReason, "resync");
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a change of the type that names no record reads the list again", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.agents.set(agentId(2), makeAgent(2));
      yield* Queue.offer(queue, {
        aggregateTypes: ["routine"],
        kind: "records",
      });
      yield* advance(300);
      assert.equal(calls(node, "agents.list").length, 1);
      yield* Queue.offer(queue, { aggregateTypes: ["agent"], kind: "records" });
      yield* advance(300);
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(reloaded.reloadReason, "resync");
      assert.equal(reloaded.records.length, 2);
      assert.deepEqual(showsOf(node), []);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a burst that names more records than worth reading one by one reads the list", () => {
  const node = makeRecordsNode();
  seedAgents(node, 70);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      const ids = Array.from({ length: 65 }, (_, index) => agentId(index + 1));
      ids.forEach((id, index) => {
        node.agents.set(id, makeAgent(index + 1, "2"));
      });
      yield* Queue.offer(queue, {
        aggregateTypes: ["agent"],
        changed: ids.map((id) => ({ id, revision: "2", type: "agent" })),
        kind: "records",
      });
      yield* advance(300);
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(
        reloaded.records.filter(({ revision }) => revision === "2").length,
        65,
      );
      assert.deepEqual(showsOf(node), []);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a reread that fails falls back to reading the list", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.refuse.set("agents.show", "authorization_failed");
      node.agents.set(agentId(1), makeAgent(1, "2"));
      yield* Queue.offer(queue, changed(agentId(1), "2"));
      yield* advance(300);
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(reloaded.reloadReason, "resync");
      assert.deepEqual(
        reloaded.records.map(({ revision }) => revision),
        ["2"],
      );
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a Node instance that changed replaces the snapshot and says so", () => {
  const node = makeRecordsNode();
  seedAgents(node, 2);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      node.instance.current = "instance_two";
      node.agents.delete(agentId(1));
      node.agents.set(agentId(3), makeAgent(3, "1"));
      const fiber = yield* follow(view, changesLayer(queue));
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(reloaded.reloadReason, "instance-changed");
      assert.deepEqual(
        reloaded.records.map(({ id }) => id),
        [agentId(2), agentId(3)],
      );
      yield* advance(500);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a lost subscription reads the list again, then resubscribes", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  const watched: string[] = [];
  return run(
    node,
    Effect.gen(function* () {
      const { states, view } = yield* loadedAgents;
      node.agents.set(agentId(2), makeAgent(2));
      const fiber = yield* follow(view, flaky(watched, 1));
      const reloaded = available(
        yield* states.next(
          (next) => next.capability === "available" && next.reloaded === true,
        ),
      );
      assert.equal(reloaded.reloadReason, "subscription-lost");
      assert.equal(reloaded.records.length, 2);
      yield* advance(2500);
      assert.deepEqual(watched, ["instance_one", "instance_one"]);
      assert.equal(calls(node, "agents.list").length, 2);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a feed that ends resubscribes after two seconds without reading the list", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  const watched: string[] = [];
  const ending = Layer.succeed(NodeChanges, {
    watch: (instanceId) => {
      watched.push(instanceId);
      return watched.length === 1 ? Stream.empty : Stream.never;
    },
  });
  return run(
    node,
    Effect.gen(function* () {
      const { view } = yield* loadedAgents;
      const fiber = yield* follow(view, ending);
      yield* advance(1500);
      assert.equal(watched.length, 1);
      yield* advance(1000);
      assert.equal(watched.length, 2);
      assert.equal(calls(node, "agents.list").length, 1);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

void test("a view that lost its permission recovers on the next change of its type", () => {
  const node = makeRecordsNode();
  seedAgents(node, 1);
  return run(
    node,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { states, view } = yield* loadedAgents;
      const fiber = yield* follow(view, changesLayer(queue));
      node.refuse.set("agents.list", "authorization_failed");
      yield* Queue.offer(queue, { kind: "resync" });
      yield* advance(300);
      yield* states.next(({ capability }) => capability === "denied");
      node.refuse.delete("agents.list");
      node.agents.set(agentId(1), makeAgent(1, "2"));
      yield* advance(500);
      yield* Queue.offer(queue, changed(agentId(1), "2"));
      yield* advance(300);
      const recovered = available(
        yield* states.next((next) => next.capability === "available"),
      );
      assert.equal(recovered.reloadReason, "resync");
      assert.deepEqual(
        recovered.records.map(({ revision }) => revision),
        ["2"],
      );
      yield* Fiber.interrupt(fiber);
    }),
  );
});
