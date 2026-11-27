import {
  Deferred,
  type Duration,
  Effect,
  Fiber,
  Option,
  type Scope,
  Semaphore,
} from "effect";

/**
 * A limit a caller may wait at for its turn, within stated bounds: `slots`
 * callers run at once, at most `places` callers wait, and none waits longer
 * than `wait`. The limit refuses a caller past either bound, so a flood costs
 * at most `places` waiting fibers and `wait` of time.
 */
export type TurnAdmission = {
  readonly places: Semaphore.Semaphore;
  readonly slots: Semaphore.Semaphore;
  readonly wait: Duration.Input;
};

export const makeTurnAdmission = (input: {
  readonly places: number;
  readonly slots: number;
  readonly wait: Duration.Input;
}): TurnAdmission => ({
  places: Semaphore.makeUnsafe(input.places),
  slots: Semaphore.makeUnsafe(input.slots),
  wait: input.wait,
});

/**
 * Takes one slot for the life of the scope. A caller takes a free slot at
 * once; one that finds none waits for one at a place. Answers `false` when no
 * place is free or the wait ran out: the caller refuses then. The scope's end
 * (success, failure or interruption) is the one thing that frees the slot; the
 * place is the caller's own while it waits, and no longer.
 */
export const takeTurn = Effect.fn("Admission.takeTurn")(function* (
  admission: TurnAdmission,
): Effect.fn.Return<boolean, never, Scope.Scope> {
  const free = yield* Effect.acquireRelease(
    admission.slots.takeIfAvailable(1),
    (taken) => (taken ? admission.slots.release(1) : Effect.void),
  );
  if (free) return true;
  // The slot a waiting caller gets belongs to a fiber of the scope.
  const admitted = yield* Deferred.make<boolean>();
  const holder = yield* Effect.forkScoped(
    admission.slots.withPermits(1)(
      Effect.andThen(Deferred.succeed(admitted, true), Effect.never),
    ),
  );
  const outcome = yield* admission.places.withPermitsIfAvailable(1)(
    Deferred.await(admitted).pipe(Effect.timeoutOption(admission.wait)),
  );
  if (Option.isSome(Option.flatten(outcome))) return true;
  // A holder that got its slot as the wait ran out gives it back here.
  yield* Fiber.interrupt(holder);
  return false;
});
