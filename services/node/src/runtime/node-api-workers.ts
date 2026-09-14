import { Cause, Deferred, Effect, Exit, FiberSet, Option } from "effect";

const observeDefect = (
  effect: Effect.Effect<void, unknown>,
  forcing: Deferred.Deferred<true>,
  forcedDefect: Deferred.Deferred<true>,
) =>
  effect.pipe(
    Effect.onExit((exit) => {
      if (Exit.isSuccess(exit)) return Effect.void;
      const defect = exit.cause.reasons.find(Cause.isDieReason);
      if (defect === undefined) return Effect.void;
      return Deferred.isDone(forcing).pipe(
        Effect.flatMap((isForcing) =>
          isForcing
            ? Deferred.die(forcedDefect, defect.defect).pipe(Effect.asVoid)
            : Effect.void,
        ),
      );
    }),
  );

// Own callback-started work independently of requester lifetimes.
export const makeNodeApiWorkers = Effect.gen(function* () {
  const workers = yield* FiberSet.make();
  const forcing = yield* Deferred.make<true>();
  const forcedDefect = yield* Deferred.make<true>();
  const runWorker = yield* FiberSet.runtime(workers)();
  return {
    awaitIdle: FiberSet.awaitEmpty(workers),
    forceTeardown: Effect.gen(function* () {
      yield* Deferred.succeed(forcing, true);
      // Admission is now closed, so clear owns a fixed cohort through cleanup.
      yield* FiberSet.clear(workers);
      const failure = yield* Deferred.poll(forcedDefect);
      if (Option.isSome(failure)) yield* failure.value;
    }),
    run: (effect: Effect.Effect<void, unknown>) => {
      // Native callbacks must not add work while clear awaits finalizers.
      // Check and insertion share this synchronous callback turn.
      if (Deferred.isDoneUnsafe(forcing)) return;
      runWorker(observeDefect(effect, forcing, forcedDefect));
    },
  };
});
