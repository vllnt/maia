import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import { LOCAL_NODE, makeNodeRegistry } from "./node-registry.js";

const remote = {
  hostLabel: "vps-master",
  kind: "remote",
  nodeId: "vps",
} as const;

void test("health is unknown, ready, stale and offline only from real exchanges", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const registry = yield* makeNodeRegistry(
        [LOCAL_NODE, remote],
        "30 seconds",
      );
      const health = () =>
        Effect.map(registry.nodes, (nodes) =>
          nodes.map((node) => `${node.hostLabel}:${node.health}`),
        );
      assert.deepEqual(yield* health(), [
        "This computer:unknown",
        "vps-master:unknown",
      ]);
      yield* TestClock.adjust("1 second");
      yield* registry.recordContact("local", "instance_one");
      assert.deepEqual(yield* health(), [
        "This computer:ready",
        "vps-master:unknown",
      ]);
      yield* TestClock.adjust("31 seconds");
      assert.deepEqual(yield* health(), [
        "This computer:stale",
        "vps-master:unknown",
      ]);
      yield* registry.recordFailure("vps", "offline");
      yield* registry.recordFailure("local", "timed_out");
      const nodes = yield* registry.nodes;
      assert.deepEqual(
        nodes.map((node) => [node.health, node.lastFailure, node.instanceId]),
        [
          ["offline", "timed_out", "instance_one"],
          ["offline", "offline", undefined],
        ],
      );
      yield* TestClock.adjust("1 second");
      yield* registry.recordContact("local", "instance_two");
      const local = (yield* registry.nodes)[0];
      assert.equal(local?.health, "ready");
      assert.equal(local?.instanceId, "instance_two");
      const unknown = yield* Effect.flip(registry.recordContact("nope"));
      assert.equal(unknown.nodeId, "nope");
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("watch reports a Node turning stale with no exchange and skips repeats", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* makeNodeRegistry([LOCAL_NODE], "10 seconds");
        const seen: string[] = [];
        const fiber = yield* Effect.forkScoped(
          Stream.runForEach(registry.watch, (nodes) =>
            Effect.sync(() => {
              seen.push(nodes.map((node) => node.health).join(","));
            }),
          ),
        );
        yield* TestClock.adjust("1 millis");
        yield* registry.recordContact("local", "instance_one");
        yield* TestClock.adjust("2 seconds");
        yield* registry.recordContact("local", "instance_one");
        yield* TestClock.adjust("20 seconds");
        yield* Fiber.interrupt(fiber);
        assert.deepEqual(seen, ["unknown", "ready", "stale"]);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));
