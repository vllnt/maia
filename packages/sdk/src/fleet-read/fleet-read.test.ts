import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";

import type { SupervisionAnswer } from "../session-supervision/index.js";

import {
  askEveryNode,
  FLEET_ASK_CONCURRENCY,
  mergeNodePages,
} from "./fleet-read.js";

type Page = {
  readonly items: readonly { readonly id: string }[];
  readonly nextCursor?: string;
};

const answered = (page: Page): SupervisionAnswer<Page> => ({
  ok: true,
  value: page,
});

void test("a read of every Node labels each Node's rows, an ID two Nodes hold once per Node, and each next page, and a silent Node is unknown after 12 s, never dropped", async () => {
  const merged = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        askEveryNode(
          [
            {
              node: "local",
              reach: Effect.succeed(answered({ items: [{ id: "session_b" }] })),
            },
            {
              node: "studio",
              reach: Effect.succeed(
                answered({ items: [{ id: "session_b" }], nextCursor: "c2" }),
              ),
            },
            { node: "silent", reach: Effect.never },
            {
              node: "refusing",
              reach: Effect.succeed<SupervisionAnswer<Page>>({
                error: {
                  code: "permission_denied",
                  message: "No.",
                  retryable: false,
                },
                ok: false,
              }),
            },
          ],
          (reach) => reach,
        ),
      );
      yield* TestClock.adjust("11999 millis");
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* TestClock.adjust("1 millis");
      return mergeNodePages(yield* Fiber.join(fiber));
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.deepEqual(merged, {
    items: [
      { id: "session_b", node: "local" },
      { id: "session_b", node: "studio" },
    ],
    nodes: [
      { node: "local", reachability: "reachable" },
      { nextCursor: "c2", node: "studio", reachability: "reachable" },
      {
        error: {
          code: "node_unavailable",
          message: "Node silent did not answer within 12s.",
          retryable: true,
        },
        node: "silent",
        reachability: "unknown",
      },
      {
        error: { code: "permission_denied", message: "No.", retryable: false },
        node: "refusing",
        reachability: "reachable",
      },
    ],
  });
});

void test("one Node alone is asked without the fleet deadline, as a read of that Node", async () => {
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        askEveryNode([{ node: "local", reach: undefined }], () => Effect.never),
      );
      yield* TestClock.adjust("1 minute");
      const polled = fiber.pollUnsafe();
      yield* Fiber.interrupt(fiber);
      return polled === undefined ? "pending" : "settled";
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(outcome, "pending");
});

void test("a read of every Node asks at most four Nodes at a time", async () => {
  const peak = await Effect.runPromise(
    Effect.gen(function* () {
      const running = yield* Ref.make(0);
      const highest = yield* Ref.make(0);
      yield* askEveryNode(
        Array.from({ length: 9 }, (_, index) => ({
          node: `node-${String(index)}`,
          reach: undefined,
        })),
        () =>
          Effect.gen(function* () {
            const now = yield* Ref.updateAndGet(running, (count) => count + 1);
            yield* Ref.update(highest, (count) => Math.max(count, now));
            yield* Effect.yieldNow;
            yield* Ref.update(running, (count) => count - 1);
            return answered({ items: [] });
          }),
      );
      return yield* Ref.get(highest);
    }),
  );
  assert.equal(FLEET_ASK_CONCURRENCY, 4);
  assert.equal(peak, 4);
});
