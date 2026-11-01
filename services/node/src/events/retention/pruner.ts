import { Clock, Duration, Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type EventRetention,
  isOverLimit,
  retentionEnabled,
  retentionMaxAgeMs,
  retentionMaxBytes,
} from "./limits.js";
import type { PruneInput, PruneResult } from "./prune.js";

/** One prune batch. A failed checkpoint after the delete does not undo the delete. */
export type PruneBatch = PruneResult & { readonly checkpointFailed: boolean };

/** What the pruner needs from the database: every call holds the Node's writer for one synchronous step. */
export type EventPrunerStore = {
  /** Resets the log without waiting; false while a reader holds it. */
  readonly checkpointEventJournal: () => Effect.Effect<
    boolean,
    NodeRuntimeError
  >;
  /** Deletes one batch, then moves what readers allow out of the log. */
  readonly pruneEventJournalBatch: (
    input: PruneInput,
  ) => Effect.Effect<PruneBatch, NodeRuntimeError>;
  readonly readEventRetention: (
    nowMs: number,
  ) => Effect.Effect<EventRetention, NodeRuntimeError>;
  /** Records whether a reader blocked the last end-of-run checkpoint. */
  readonly recordEventCheckpoint: (blocked: boolean) => Effect.Effect<void>;
};

const BATCH_LIMIT = 1000;
/** Loop budget by the monotonic clock. Batches, yields and checkpoints all count against it. */
const BUDGET_NANOS = 5_000_000_000n;
const YIELD = Duration.millis(50);
const IDLE_DELAY = Duration.seconds(60);
/** The delay while over a limit, after a failed run, and for the one retry of a blocked checkpoint. */
const RETRY_DELAY = Duration.seconds(10);

/**
 * Deletes batches until the limits hold or the budget ends, and returns
 * the rows deleted. The writer is free again before each yield. Interruption
 * lands between batches: a batch in progress runs to its end.
 */
const pruneBatches = (
  store: EventPrunerStore,
  started: bigint,
  deleted: number,
): Effect.Effect<number, NodeRuntimeError> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const batch = yield* store.pruneEventJournalBatch({
      cutoffMs: now - retentionMaxAgeMs,
      limit: BATCH_LIMIT,
      maxBytes: retentionMaxBytes,
    });
    if (batch.checkpointFailed) {
      yield* Effect.logWarning("maia.node.event_journal_checkpoint_failed");
    }
    const total = deleted + batch.deleted;
    if (!batch.more) return total;
    yield* Effect.sleep(YIELD);
    const elapsed = (yield* Clock.monotonicTimeNanos) - started;
    return elapsed >= BUDGET_NANOS
      ? total
      : yield* pruneBatches(store, started, total);
  });

/** Logs a run that outlasted the budget, whether it ended, failed or stopped. */
const warnOverrun = (started: bigint) =>
  Clock.monotonicTimeNanos.pipe(
    Effect.flatMap((now) =>
      now - started > BUDGET_NANOS
        ? Effect.logWarning(
            "maia.node.event_journal_prune_overran",
            new Map<string, unknown>([
              [
                "overranMs",
                Number((now - started - BUDGET_NANOS) / 1_000_000n),
              ],
            ]),
          )
        : Effect.void,
    ),
  );

/**
 * One run. After deleting, or while a checkpoint is still blocked, it makes
 * one non-waiting TRUNCATE attempt and records whether a reader held the log.
 * Returns true when a reader blocks the checkpoint.
 */
export const runEventPrunerOnce = (
  store: EventPrunerStore,
  blockedBefore: boolean,
): Effect.Effect<boolean, NodeRuntimeError> =>
  Clock.monotonicTimeNanos.pipe(
    Effect.flatMap((started) =>
      Effect.gen(function* () {
        const deleted = yield* pruneBatches(store, started, 0);
        if (deleted === 0 && !blockedBefore) return false;
        // A truncate that throws leaves the checkpoint unproven, so the status reads blocked.
        const blocked = !(yield* store
          .checkpointEventJournal()
          .pipe(Effect.tapError(() => store.recordEventCheckpoint(true))));
        yield* store.recordEventCheckpoint(blocked);
        return blocked;
      }).pipe(Effect.ensuring(warnOverrun(started))),
    ),
  );

type Pace = {
  readonly blocked: boolean;
  readonly delay: Duration.Duration;
  readonly retried: boolean;
};

/**
 * The next delay: 10 s while over a limit; otherwise 60 s, except that a
 * blocked checkpoint gets one 10 s retry once the limits hold.
 */
const paced = (blocked: boolean, over: boolean, retried: boolean): Pace => {
  if (over) return { blocked, delay: RETRY_DELAY, retried: false };
  if (blocked && !retried)
    return { blocked, delay: RETRY_DELAY, retried: true };
  return { blocked, delay: IDLE_DELAY, retried: blocked && retried };
};

const failed: Pace = { blocked: true, delay: RETRY_DELAY, retried: false };

const step = (store: EventPrunerStore, pace: Pace) =>
  runEventPrunerOnce(store, pace.blocked).pipe(
    Effect.flatMap((blocked) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => store.readEventRetention(now)),
        Effect.map((retention) =>
          paced(blocked, isOverLimit(retention), pace.retried),
        ),
      ),
    ),
    Effect.tapError((error) =>
      Effect.logWarning(
        "maia.node.event_journal_prune_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.tapDefect(() =>
      Effect.logWarning(
        "maia.node.event_journal_prune_failed",
        new Map<string, unknown>([["code", "defect"]]),
      ),
    ),
    // A failed run may have deleted rows without the final checkpoint, so the retry makes one.
    Effect.catch(() => Effect.succeed(failed)),
    Effect.catchDefect(() => Effect.succeed(failed)),
  );

/** Runs until interrupted: wait, run, and wait again. A failure waits 10 s and tries again, never sooner. */
const loop = (store: EventPrunerStore, pace: Pace): Effect.Effect<never> =>
  Effect.sleep(pace.delay).pipe(
    Effect.flatMap(() => step(store, pace)),
    Effect.flatMap((next) => loop(store, next)),
  );

export const runEventPruner = (store: EventPrunerStore): Effect.Effect<never> =>
  loop(store, { blocked: false, delay: IDLE_DELAY, retried: false });

/**
 * Starts the pruner in the Node's scope. Closing the scope interrupts it and
 * waits for the batch in progress before the database closes. The gate comes
 * first, so with the gate off nothing exists, schedules or runs.
 */
export const startEventPruner = (
  store: EventPrunerStore,
): Effect.Effect<void, never, Scope.Scope> =>
  retentionEnabled
    ? Effect.asVoid(Effect.forkScoped(runEventPruner(store)))
    : Effect.void;
