import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  makeBoot,
  type NodeLifecycle,
  NodeLifecycleError,
  type NodeLifecycleState,
} from "./boot.js";

const ready: NodeLifecycleState = { instanceId: "instance_1", state: "ready" };
const starting: NodeLifecycleState = { state: "starting" };
const notRunning: NodeLifecycleState = {
  reason: "node_not_running",
  state: "unavailable",
};

/**
 * A scripted host: each status read takes the next scripted answer and the
 * last one repeats; `start` answers from its own script. The host records each call.
 */
const scriptedHost = (script: {
  readonly start?: readonly NodeLifecycleState[];
  readonly status: readonly NodeLifecycleState[];
}) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<readonly string[]>([]);
    const statuses = yield* Ref.make(script.status);
    const starts = yield* Ref.make(script.start ?? [ready]);
    const next = (
      queue: Ref.Ref<readonly NodeLifecycleState[]>,
      name: string,
    ): Effect.Effect<NodeLifecycleState> =>
      Ref.update(calls, (all) => [...all, name]).pipe(
        Effect.andThen(Ref.get(queue)),
        Effect.tap((items) =>
          Ref.set(queue, items.length > 1 ? items.slice(1) : items),
        ),
        Effect.map((items) => items[0] ?? ready),
      );
    const lifecycle: NodeLifecycle = {
      start: next(starts, "start"),
      status: next(statuses, "status"),
    };
    return { calls: Ref.get(calls), lifecycle };
  });

/** Lets forked fibers run to their next sleep. */
const settle = Effect.forEach(
  Array.from({ length: 20 }),
  () => Effect.yieldNow,
);

void test("a ready Node mounts at once and is never started", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({ status: [ready] });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      assert.deepEqual(yield* boot.current, {
        instanceId: "instance_1",
        phase: "ready",
      });
      assert.deepEqual(yield* host.calls, ["status"]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a starting Node is started once (idempotent) and read with a growing pause", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [starting],
        status: [starting, starting, starting, ready],
      });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      assert.equal((yield* boot.current).phase, "waiting");
      assert.deepEqual(yield* host.calls, ["status", "start"]);
      // 250 ms, then 500 ms, then 1 s: no read before each pause ends.
      yield* TestClock.adjust("249 millis");
      yield* settle;
      assert.equal((yield* host.calls).length, 2);
      yield* TestClock.adjust("1 millis");
      yield* settle;
      assert.deepEqual(yield* host.calls, ["status", "start", "status"]);
      yield* TestClock.adjust("500 millis");
      yield* settle;
      assert.equal((yield* host.calls).length, 4);
      assert.equal((yield* boot.current).phase, "waiting");
      yield* TestClock.adjust("1 second");
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
      assert.equal(
        (yield* host.calls).filter((call) => call === "start").length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a host still detecting at launch is asked to start, then waited for", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [starting],
        status: [{ state: "detecting" }, ready],
      });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      assert.deepEqual(yield* host.calls, ["status", "start"]);
      yield* TestClock.adjust("250 millis");
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a stopped Node is started once, then waited for", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [starting],
        status: [notRunning, starting, ready],
      });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      assert.equal((yield* boot.current).phase, "waiting");
      assert.deepEqual(yield* host.calls, ["status", "start"]);
      yield* TestClock.adjust("250 millis");
      yield* settle;
      yield* TestClock.adjust("500 millis");
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
      assert.deepEqual(yield* host.calls, [
        "status",
        "start",
        "status",
        "status",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a failed start stops with its reason, and Start Maia runs the sequence again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [{ reason: "spawn_failed", state: "failed" }, ready],
        status: [notRunning],
      });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      assert.deepEqual(yield* boot.current, {
        phase: "stopped",
        reason: "spawn_failed",
      });
      assert.deepEqual(yield* host.calls, ["status", "start"]);
      yield* boot.restart;
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
      assert.deepEqual(yield* host.calls, [
        "status",
        "start",
        "status",
        "start",
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a Node that never becomes ready stops at the timeout, honestly", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [starting],
        status: [starting],
      });
      const boot = yield* makeBoot(host.lifecycle, { timeout: "10 seconds" });
      yield* settle;
      yield* TestClock.adjust("9 seconds");
      yield* settle;
      assert.equal((yield* boot.current).phase, "waiting");
      const reads = (yield* host.calls).length;
      // The pause stops growing at 2 seconds, so reads keep coming.
      assert.ok(reads >= 6, `expected at least 6 reads, saw ${String(reads)}`);
      yield* TestClock.adjust("2 seconds");
      yield* settle;
      assert.deepEqual(yield* boot.current, {
        phase: "stopped",
        reason: "readiness_timeout",
      });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a host call that never answers still ends at the timeout", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const boot = yield* makeBoot(
        { start: Effect.never, status: Effect.never },
        { timeout: "10 seconds" },
      );
      yield* settle;
      assert.equal((yield* boot.current).phase, "checking");
      yield* TestClock.adjust("10 seconds");
      yield* settle;
      assert.deepEqual(yield* boot.current, {
        phase: "stopped",
        reason: "readiness_timeout",
      });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a missed status answer while starting keeps waiting", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const answers = yield* Ref.make(0);
      const status = Ref.updateAndGet(answers, (count) => count + 1).pipe(
        Effect.flatMap((count) => {
          if (count === 1) return Effect.succeed<NodeLifecycleState>(starting);
          if (count === 2)
            return Effect.fail(new NodeLifecycleError({ message: "busy" }));
          return Effect.succeed(ready);
        }),
      );
      const boot = yield* makeBoot({ start: Effect.succeed(starting), status });
      yield* settle;
      yield* TestClock.adjust("250 millis");
      yield* settle;
      assert.equal((yield* boot.current).phase, "waiting");
      yield* TestClock.adjust("500 millis");
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("an unreachable host stops instead of retrying blindly", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const failing = Ref.update(calls, (count) => count + 1).pipe(
        Effect.andThen(
          Effect.fail(new NodeLifecycleError({ message: "denied" })),
        ),
      );
      const boot = yield* makeBoot({ start: failing, status: failing });
      yield* settle;
      assert.deepEqual(yield* boot.current, {
        phase: "stopped",
        reason: "host_unreachable",
      });
      assert.equal(yield* Ref.get(calls), 2);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

void test("a second Start Maia while one runs is ignored", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* scriptedHost({
        start: [starting],
        status: [starting, ready],
      });
      const boot = yield* makeBoot(host.lifecycle);
      yield* settle;
      yield* boot.restart;
      yield* boot.restart;
      yield* settle;
      assert.deepEqual(yield* host.calls, ["status", "start"]);
      yield* TestClock.adjust("250 millis");
      yield* settle;
      assert.equal((yield* boot.current).phase, "ready");
      assert.deepEqual(yield* host.calls, ["status", "start", "status"]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));
