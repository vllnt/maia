import { Deferred, Duration, Effect } from "effect";

/** How long an Undo toast holds an action before the real call goes out. */
export const UNDO_WINDOW = Duration.seconds(5);

/**
 * One held action: `commit` runs once the window ends, or at once when a
 * newer action flushes this one; interrupting the hold (Undo) means the
 * call never goes out.
 */
export const holdThenCommit = <TValue, TError, TContext>(
  commit: Effect.Effect<TValue, TError, TContext>,
  flush: Deferred.Deferred<boolean>,
  window: Duration.Input = UNDO_WINDOW,
) =>
  Effect.raceFirst(Effect.sleep(window), Deferred.await(flush)).pipe(
    Effect.andThen(commit),
  );
