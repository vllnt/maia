import { Cause, Clock, Effect, Exit } from "effect";

const outcomeOf = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) {
    return "ok";
  }
  if (Cause.hasInterrupts(exit.cause)) {
    return "interrupted";
  }
  return Cause.hasDies(exit.cause) ? "defect" : "failed";
};

/**
 * Logs when a step of an update starts and how it ended (`ok`, `failed`,
 * `interrupted` or `defect`) with its duration, so an incident has a time on
 * record. The step's own result and error pass through unchanged.
 */
export const logStep =
  (step: string) =>
  <TValue, TError, TContext>(
    effect: Effect.Effect<TValue, TError, TContext>,
  ): Effect.Effect<TValue, TError, TContext> =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      yield* Effect.logInfo(`step=${step} state=start`);
      return yield* effect.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const ms = (yield* Clock.currentTimeMillis) - started;
            yield* Effect.logInfo(
              `step=${step} state=${outcomeOf(exit)} ms=${String(ms)}`,
            );
          }),
        ),
      );
    });
