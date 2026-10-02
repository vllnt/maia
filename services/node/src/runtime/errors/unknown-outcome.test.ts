import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Ref } from "effect";
import { describe, expect } from "vitest";

import { fenceUnknownOutcome } from "./unknown-outcome.js";

const counter = Ref.make(0);
const countFence = (fences: Ref.Ref<number>) =>
  Ref.update(fences, (n) => n + 1);

describe("fenceUnknownOutcome", () => {
  it.effect("fences failures and interruptions, never a success", () =>
    Effect.gen(function* () {
      const fences = yield* counter;
      expect(
        yield* fenceUnknownOutcome(Effect.succeed("done"), () =>
          countFence(fences),
        ),
      ).toBe("done");
      expect(yield* Ref.get(fences)).toBe(0);

      const failed = yield* Effect.exit(
        fenceUnknownOutcome(Effect.fail("dispatch"), () => countFence(fences)),
      );
      expect(failed).toEqual(Exit.fail("dispatch"));
      expect(yield* Ref.get(fences)).toBe(1);

      const started = yield* Deferred.make<boolean>();
      const fiber = yield* fenceUnknownOutcome(
        Deferred.succeed(started, true).pipe(Effect.andThen(Effect.never)),
        () => countFence(fences),
      ).pipe(Effect.forkChild());
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      expect(yield* Ref.get(fences)).toBe(2);
    }),
  );

  it.effect(
    "surfaces only the fence failure when the fence cannot persist",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          fenceUnknownOutcome(Effect.fail("dispatch"), () =>
            Effect.fail("fence"),
          ),
        );
        expect(exit).toEqual(Exit.fail("fence"));
      }),
  );
});
