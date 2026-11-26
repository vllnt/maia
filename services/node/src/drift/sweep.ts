import { Clock, Duration, Effect, type Scope } from "effect";

import type { DriftDatabaseOperations } from "./database-operations.js";
import { DRIFT_SWEEP_INTERVAL_MILLISECONDS } from "./rules.js";

/**
 * Runs until interrupted: one pass a minute, and the next page at once while
 * a pass leaves goals for it. A failed pass logs, waits a minute and starts
 * again from the first page.
 */
const loop = (
  store: DriftDatabaseOperations,
  watchingSince: number,
  after: string,
): Effect.Effect<never> =>
  (after === ""
    ? Effect.sleep(Duration.millis(DRIFT_SWEEP_INTERVAL_MILLISECONDS))
    : Effect.void
  ).pipe(
    Effect.flatMap(() => store.sweepDrift({ after, watchingSince })),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("maia.node.drift_sweep_failed", error.code),
        "",
      ),
    ),
    Effect.flatMap((next) => loop(store, watchingSince, next)),
  );

/**
 * Starts the goal-drift sweep in the Node's scope (DRIFT, D-353): the one
 * bounded schedule that evaluates the drift rules, since a stall is the
 * absence of any commit. Quiet time counts from this start.
 */
export const startDriftSweep = (
  store: DriftDatabaseOperations,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const watchingSince = yield* Clock.currentTimeMillis;
    yield* Effect.forkScoped(loop(store, watchingSince, ""));
  });
