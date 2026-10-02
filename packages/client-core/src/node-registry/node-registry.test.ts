import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  LOCAL_NODE,
  makeNodeRegistry,
  NODE_CONNECTING,
  remoteNodeEntry,
} from "./node-registry.js";

const remote = remoteNodeEntry({
  host: "deploy@vps.example",
  name: "vps-master",
});

void test("health is connecting, ready, stale and unreachable only from real exchanges", () =>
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
        "This computer:connecting",
        "vps-master:connecting",
      ]);
      yield* TestClock.adjust("1 second");
      yield* registry.recordContact("local", "instance_one");
      assert.deepEqual(yield* health(), [
        "This computer:ready",
        "vps-master:connecting",
      ]);
      yield* TestClock.adjust("31 seconds");
      assert.deepEqual(yield* health(), [
        "This computer:stale",
        "vps-master:connecting",
      ]);
      yield* registry.recordFailure(remote.nodeId, NODE_CONNECTING);
      assert.equal((yield* registry.nodes)[1]?.health, "connecting");
      const refused =
        "ssh: connect to host vps.example port 22: Connection refused";
      yield* registry.recordFailure(remote.nodeId, refused);
      yield* registry.recordFailure("local", "timed_out");
      const nodes = yield* registry.nodes;
      assert.deepEqual(
        nodes.map((node) => [node.health, node.lastFailure, node.instanceId]),
        [
          ["unreachable", "timed_out", "instance_one"],
          ["unreachable", refused, undefined],
        ],
      );
      assert.deepEqual(remote, {
        address: "deploy@vps.example",
        hostLabel: "vps-master",
        kind: "remote",
        nodeId: "remote:vps-master",
      });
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
        assert.deepEqual(seen, ["connecting", "ready", "stale"]);
      }),
    ).pipe(Effect.provide(TestClock.layer())),
  ));

void test("new entries keep the exchanges of Nodes still listed and drop the rest", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const registry = yield* makeNodeRegistry([LOCAL_NODE, remote]);
      yield* registry.recordContact("local", "instance_one");
      yield* registry.recordFailure(remote.nodeId, "refused");
      const lab = remoteNodeEntry({ host: "lab.example", name: "lab" });
      yield* registry.setEntries([LOCAL_NODE, lab]);
      const nodes = yield* registry.nodes;
      assert.deepEqual(
        nodes.map((node) => [node.nodeId, node.health, node.instanceId]),
        [
          ["local", "ready", "instance_one"],
          ["remote:lab", "connecting", undefined],
        ],
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));
