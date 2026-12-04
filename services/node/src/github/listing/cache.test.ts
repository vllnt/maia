import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { makeCodeHostCache, makeReadBudget } from "./cache.js";

const setup = Effect.gen(function* () {
  const cache = yield* makeCodeHostCache<string>(yield* makeReadBudget);
  const reads = yield* Ref.make(0);
  const gate = yield* Deferred.make<boolean>();
  const read = Effect.gen(function* () {
    yield* Ref.update(reads, (count) => count + 1);
    yield* Deferred.await(gate);
    return "answer";
  });
  return { cache, gate, read, reads };
});

it.effect("joins every caller to the one read in flight for a key", () =>
  Effect.gen(function* () {
    const { cache, gate, read, reads } = yield* setup;
    const first = yield* Effect.forkChild(
      cache.get({ key: "k", read, refresh: false }),
    );
    const second = yield* Effect.forkChild(
      cache.get({ key: "k", read, refresh: true }),
    );
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    expect(yield* Ref.get(reads)).toBe(1);
    yield* Deferred.succeed(gate, true);
    const answers = yield* Fiber.joinAll([first, second]);
    expect(answers.map(({ value }) => value)).toEqual(["answer", "answer"]);
    expect(yield* Ref.get(reads)).toBe(1);
  }),
);

it.effect("says a read runs while a stale answer stands", () =>
  Effect.gen(function* () {
    const { cache, gate, read } = yield* setup;
    yield* Deferred.succeed(gate, true);
    yield* cache.get({ key: "k", read, refresh: false });
    yield* TestClock.adjust("31 seconds");
    const pending = { key: "k", read: Effect.never, refresh: false };
    const stale = yield* cache.get(pending);
    const during = yield* cache.get(pending);
    expect([stale.refreshing, during.refreshing, during.value]).toEqual([
      true,
      true,
      "answer",
    ]);
  }),
);

it.effect("answers unavailable when a read dies, and reads the key again", () =>
  Effect.gen(function* () {
    const { cache } = yield* setup;
    const died = yield* cache.get({
      key: "k",
      read: Effect.die("a defect"),
      refresh: false,
    });
    expect([died.value, died.refreshError]).toEqual([undefined, "unavailable"]);
    const next = yield* cache.get({
      key: "k",
      read: Effect.succeed("answer"),
      refresh: false,
    });
    expect(next.value).toBe("answer");
  }),
);
