import { Effect, Exit } from "effect";

/**
 * Runs `dispatch` and, when it fails, dies or stops on interruption, records
 * its unknown outcome with `fence` before re-raising. A fence that cannot persist
 * is the failure the caller sees. `Effect.onExit` would keep the dispatch
 * failure ahead of it, and typed handlers would then drop the fence failure.
 */
export const fenceUnknownOutcome = <TValue, TError, TFenceError, TContext>(
  dispatch: Effect.Effect<TValue, TError, TContext>,
  fence: () => Effect.Effect<unknown, TFenceError, TContext>,
): Effect.Effect<TValue, TError | TFenceError, TContext> =>
  Effect.uninterruptibleMask((restore) =>
    restore(dispatch).pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Exit.isSuccess(exit) ? exit : fence().pipe(Effect.andThen(exit)),
      ),
    ),
  );
