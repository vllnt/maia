import { Deferred, Effect, Exit, Fiber, Option, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeTurnAdmission, takeTurn, type TurnAdmission } from "./turn.js";

const runTest = <TValue>(program: Effect.Effect<TValue>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

/** Every slot and waiting place is free again: nothing a caller took stayed held. */
const nothingHeld = (admission: TurnAdmission, slots: number, places: number) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const free = yield* admission.slots.withPermitsIfAvailable(slots)(
      admission.places.withPermitsIfAvailable(places)(Effect.void),
    );
    expect(Option.isSome(Option.flatten(free))).toBe(true);
  });

/** A caller that holds its turn until `release`, and reports whether it got one. */
const holdTurn = (admission: TurnAdmission, release: Deferred.Deferred<true>) =>
  Effect.scoped(
    Effect.flatMap(takeTurn(admission), (admitted) =>
      admitted
        ? Effect.as(Deferred.await(release), "served")
        : Effect.succeed("refused"),
    ),
  );

describe("waiting for a turn at a limit", () => {
  it("serves a caller that waited once a slot frees, and holds nothing after", () =>
    runTest(
      Effect.gen(function* () {
        const admission = makeTurnAdmission({
          places: 1,
          slots: 1,
          wait: "3 seconds",
        });
        const release = yield* Deferred.make<true>();
        const first = yield* Effect.forkChild(holdTurn(admission, release));
        yield* Effect.yieldNow;
        const second = yield* Effect.forkChild(holdTurn(admission, release));
        yield* TestClock.adjust("2999 millis");
        expect(second.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(first)).toBe("served");
        expect(yield* Fiber.join(second)).toBe("served");
        yield* nothingHeld(admission, 1, 1);
      }),
    ));

  it("refuses a caller whose wait ran out, and holds nothing after", () =>
    runTest(
      Effect.gen(function* () {
        const admission = makeTurnAdmission({
          places: 1,
          slots: 1,
          wait: "3 seconds",
        });
        const release = yield* Deferred.make<true>();
        const first = yield* Effect.forkChild(holdTurn(admission, release));
        yield* Effect.yieldNow;
        const second = yield* Effect.forkChild(holdTurn(admission, release));
        yield* TestClock.adjust("3 seconds");
        expect(yield* Fiber.join(second)).toBe("refused");
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(first)).toBe("served");
        yield* nothingHeld(admission, 1, 1);
      }),
    ));

  it("holds nothing after a refusal, while the refused caller's scope stays open", () =>
    runTest(
      Effect.gen(function* () {
        const admission = makeTurnAdmission({
          places: 1,
          slots: 1,
          wait: "3 seconds",
        });
        const release = yield* Deferred.make<true>();
        const first = yield* Effect.forkChild(holdTurn(admission, release));
        yield* Effect.yieldNow;
        const scope = yield* Scope.make();
        const second = yield* Effect.forkChild(
          takeTurn(admission).pipe(Scope.provide(scope)),
        );
        yield* TestClock.adjust("3 seconds");
        expect(yield* Fiber.join(second)).toBe(false);
        // The slot frees after the refusal: the refused caller must not take it.
        yield* Deferred.succeed(release, true);
        expect(yield* Fiber.join(first)).toBe("served");
        yield* nothingHeld(admission, 1, 1);
        yield* Scope.close(scope, Exit.void);
      }),
    ));

  it("refuses at once a caller past the last place: the queue is bounded", () =>
    runTest(
      Effect.gen(function* () {
        const admission = makeTurnAdmission({
          places: 1,
          slots: 1,
          wait: "3 seconds",
        });
        const release = yield* Deferred.make<true>();
        const held = yield* Effect.forEach([1, 2], () =>
          Effect.forkChild(holdTurn(admission, release)).pipe(
            Effect.tap(() => Effect.yieldNow),
          ),
        );
        expect(yield* holdTurn(admission, release)).toBe("refused");
        yield* Deferred.succeed(release, true);
        expect(yield* Effect.forEach(held, Fiber.join)).toStrictEqual([
          "served",
          "served",
        ]);
        yield* nothingHeld(admission, 1, 1);
      }),
    ));

  it("holds nothing after a caller is interrupted while it waits or runs, or fails", () =>
    runTest(
      Effect.gen(function* () {
        const admission = makeTurnAdmission({
          places: 2,
          slots: 1,
          wait: "3 seconds",
        });
        const release = yield* Deferred.make<true>();
        const running = yield* Effect.forkChild(holdTurn(admission, release));
        yield* Effect.yieldNow;
        const waiting = yield* Effect.forkChild(holdTurn(admission, release));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(waiting);
        yield* Fiber.interrupt(running);
        const failed = yield* Effect.exit(
          Effect.scoped(
            Effect.andThen(takeTurn(admission), Effect.fail("failed")),
          ),
        );
        expect(failed).toStrictEqual(Exit.fail("failed"));
        yield* nothingHeld(admission, 1, 2);
      }),
    ));
});
