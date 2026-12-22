import { Deferred, Duration, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { holdThenCommit, UNDO_WINDOW } from "./undo";

/** Holds a call that counts itself, runs `steps` against the held fiber, and returns how often the call went out. */
const play = (
  steps: (
    fiber: Fiber.Fiber<unknown>,
    flush: Deferred.Deferred<boolean>,
  ) => Effect.Effect<void>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const calls = yield* Ref.make(0);
      const flush = yield* Deferred.make<boolean>();
      const fiber = yield* Effect.forkChild(
        holdThenCommit(
          Ref.update(calls, (count) => count + 1),
          flush,
        ),
        { startImmediately: true },
      );
      yield* steps(fiber, flush);
      return yield* Ref.get(calls);
    }).pipe(Effect.provide(TestClock.layer())),
  );

describe("an Undo hold", () => {
  it("lasts five seconds", () => {
    expect(Duration.toMillis(UNDO_WINDOW)).toBe(5000);
  });

  it("sends nothing before the window ends, then sends the call once", async () => {
    const before = await play(() =>
      TestClock.adjust(Duration.millis(4999)).pipe(Effect.asVoid),
    );
    expect(before).toBe(0);
    const after = await play((fiber) =>
      TestClock.adjust(UNDO_WINDOW).pipe(Effect.andThen(Fiber.join(fiber))),
    );
    expect(after).toBe(1);
  });

  it("never sends the call when Undo interrupts the hold", async () => {
    const calls = await play((fiber) =>
      Fiber.interrupt(fiber).pipe(
        Effect.andThen(TestClock.adjust(Duration.seconds(60))),
        Effect.asVoid,
      ),
    );
    expect(calls).toBe(0);
  });

  it("sends at once when a newer action flushes it", async () => {
    const calls = await play((fiber, flush) =>
      Deferred.succeed(flush, true).pipe(Effect.andThen(Fiber.join(fiber))),
    );
    expect(calls).toBe(1);
  });
});
