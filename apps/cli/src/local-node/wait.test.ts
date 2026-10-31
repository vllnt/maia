import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import type { CliNodeEffect } from "./client.js";
import { repeatBoundedWait } from "./wait.js";

type Answer = { readonly done: boolean };

/** Each request adds `overheadMilliseconds` to the wait it asks for. */
const slowNode = (overheadMilliseconds: number, doneOnCall = Infinity) => {
  const asked: number[] = [];
  const finished: number[] = [];
  const once = (waitMilliseconds: number): CliNodeEffect<Answer> =>
    Effect.gen(function* () {
      asked.push(waitMilliseconds);
      yield* Effect.sleep(waitMilliseconds + overheadMilliseconds);
      finished.push(yield* Clock.currentTimeMillis);
      return { ok: true as const, value: { done: asked.length >= doneOnCall } };
    });
  return { asked, finished, once };
};

/** Runs a wait to the end on a test clock; returns its result and when it ended. */
const runWait = (node: ReturnType<typeof slowNode>, timeout: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        repeatBoundedWait({
          maxRequestMilliseconds: 4000,
          once: node.once,
          satisfied: (value) => value.done,
          timeoutMilliseconds: timeout,
        }),
      );
      yield* TestClock.adjust(timeout + 10_000);
      const result = yield* Fiber.join(fiber);
      return { endedAt: yield* Clock.currentTimeMillis, result };
    }).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provide(NodeCrypto.layer),
    ),
  );

void test("a wait with per-request overhead ends within its total timeout", async () => {
  const node = slowNode(500);
  const { result } = await runWait(node, 9000);
  assert.deepEqual(result, { ok: true, value: { done: false } });
  assert.deepEqual(node.asked, [4000, 4000]);
  assert.ok((node.finished.at(-1) ?? Infinity) <= 9000);
});

void test("each request asks only for the time left", async () => {
  const node = slowNode(1000);
  await runWait(node, 9000);
  assert.deepEqual(node.asked, [4000, 4000]);
  const tight = slowNode(2000);
  await runWait(tight, 9000);
  assert.deepEqual(tight.asked, [4000, 3000]);
});

void test("a satisfied answer ends the wait at once", async () => {
  const node = slowNode(0, 2);
  const { result } = await runWait(node, 60_000);
  assert.deepEqual(result, { ok: true, value: { done: true } });
  assert.deepEqual(node.asked, [4000, 4000]);
});

void test("a wall-clock rollback neither stretches nor ends the budget", async () => {
  const asked: number[] = [];
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const base = yield* Clock.Clock;
      const state = { monotonic: 0n, wall: 1_000_000_000_000 };
      const skewed: Clock.Clock = Object.assign(Object.create(base), {
        currentTimeMillis: Effect.sync(() => state.wall),
        monotonicTimeNanos: Effect.sync(() => state.monotonic),
      });
      return yield* repeatBoundedWait({
        maxRequestMilliseconds: 4000,
        once: (waitMilliseconds) =>
          Effect.sync(() => {
            asked.push(waitMilliseconds);
            state.monotonic += BigInt(waitMilliseconds) * 1_000_000n;
            state.wall -= 60_000;
            return { ok: true as const, value: { done: false } };
          }),
        satisfied: (value) => value.done,
        timeoutMilliseconds: 9000,
      }).pipe(Effect.provideService(Clock.Clock, skewed));
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.deepEqual(result, { ok: true, value: { done: false } });
  assert.deepEqual(asked, [4000, 4000, 1000]);
});
