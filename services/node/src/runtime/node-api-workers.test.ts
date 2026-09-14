import { Cause, Deferred, Effect, Exit, Fiber, Ref } from "effect";
import { expect, it } from "vitest";

import { makeNodeApiWorkers } from "./node-api-workers.js";

it("denies late callbacks during and after forced cleanup while preserving its defect", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const workers = yield* makeNodeApiWorkers;
      const started = yield* Deferred.make<true>();
      const cleaning = yield* Deferred.make<true>();
      const release = yield* Deferred.make<true>();
      const lateCalls = yield* Ref.make(0);
      const defect = new Error("First cleanup defect.");
      yield* Effect.sync(() => {
        workers.run(
          Deferred.succeed(started, true).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(
              Deferred.succeed(cleaning, true).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(Effect.die(defect)),
              ),
            ),
          ),
        );
      });
      yield* Deferred.await(started);
      yield* Effect.gen(function* () {
        const teardown = yield* workers.forceTeardown.pipe(
          Effect.exit,
          Effect.forkChild,
        );
        yield* Deferred.await(cleaning);
        yield* Effect.sync(() => {
          workers.run(Ref.update(lateCalls, (count) => count + 1));
        });
        expect(teardown.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(release, true);
        const exit = yield* Fiber.join(teardown);
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBe(defect);
        yield* workers.awaitIdle;
        yield* Effect.sync(() => {
          workers.run(Ref.update(lateCalls, (count) => count + 1));
        });
        yield* workers.awaitIdle;
        expect(yield* Ref.get(lateCalls)).toBe(0);
      }).pipe(Effect.ensuring(Deferred.succeed(release, true)));
    }).pipe(Effect.scoped),
  ));

it("keeps pre-force defects isolated and normal forced interruption successful", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const workers = yield* makeNodeApiWorkers;
      yield* Effect.sync(() => {
        workers.run(Effect.die(new Error("Isolated request defect.")));
      });
      yield* workers.awaitIdle;
      const started = yield* Deferred.make<true>();
      const cleaned = yield* Ref.make(false);
      yield* Effect.sync(() => {
        workers.run(
          Deferred.succeed(started, true).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Ref.set(cleaned, true)),
          ),
        );
      });
      yield* Deferred.await(started);
      yield* workers.forceTeardown;
      expect(yield* Ref.get(cleaned)).toBe(true);
    }).pipe(Effect.scoped),
  ));
