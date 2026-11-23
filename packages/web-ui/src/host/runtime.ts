import { Cause, Effect, Layer, ManagedRuntime } from "effect";

/**
 * The one Effect runtime of the web UI. A React hook starts every program
 * through `launchEffect`, so components never orchestrate side effects.
 */
const runtime = ManagedRuntime.make(Layer.empty);

/** Logs a defect of a program nobody observes; failures and interruption stay with the program. */
const reportDefects = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): Effect.Effect<TValue, TError> =>
  Effect.tapCause(effect, (cause) =>
    Cause.hasDies(cause)
      ? Effect.logError("A web UI program died.", cause)
      : Effect.void,
  );

/**
 * Starts `effect` and returns the function that interrupts it, the shape a
 * React effect cleanup expects.
 */
export const launchEffect = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
): (() => void) => {
  const interrupt = runtime.runCallback(reportDefects(effect));
  return () => {
    interrupt();
  };
};
