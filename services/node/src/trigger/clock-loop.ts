import { Duration, Effect, Schedule } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { TriggerDatabaseOperations } from "./database-operations.js";

/** How often the Node looks for due `time` triggers and expired ones. */
export const TRIGGER_CLOCK_EVERY: Duration.Duration = Duration.seconds(5);
/** How often the Node prunes the triggers that ended over a week ago. */
export const TRIGGER_PRUNE_EVERY: Duration.Duration = Duration.hours(1);

const logged =
  (event: string) =>
  (error: NodeRuntimeError): Effect.Effect<void> =>
    Effect.logWarning(
      `maia.node.${event}`,
      new Map<string, unknown>([["code", error.code]]),
    );

/**
 * Runs the trigger clock for the life of the caller's scope: a pass at once,
 * so a Node that was down fires what came due meanwhile, then one every
 * `TRIGGER_CLOCK_EVERY`; a prune at once, then every hour. A failed pass is
 * logged and the next one runs.
 */
export const startTriggerClock = (
  database: Pick<
    TriggerDatabaseOperations,
    "pruneEndedTriggers" | "runTriggerClock"
  >,
) =>
  Effect.forkScoped(
    database
      .runTriggerClock()
      .pipe(
        Effect.catch(logged("trigger_clock_failed")),
        Effect.repeat(Schedule.spaced(TRIGGER_CLOCK_EVERY)),
      ),
  ).pipe(
    Effect.andThen(
      Effect.forkScoped(
        database
          .pruneEndedTriggers()
          .pipe(
            Effect.catch(logged("trigger_prune_failed")),
            Effect.repeat(Schedule.spaced(TRIGGER_PRUNE_EVERY)),
          ),
      ),
    ),
    Effect.asVoid,
  );
