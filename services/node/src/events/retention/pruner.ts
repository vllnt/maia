import { Clock, Duration, Effect, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { CurrentNodeSettings } from "../../settings/index.js";

import {
  type EventRetention,
  isOverSize,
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

/** What a run has done so far. Mutable, so an error mid-run keeps what earlier batches did. */
type Progress = {
  /** Whether the run may delete a batch of expired rows. */
  readonly ageBatch: boolean;
  checkpointFailed: boolean;
  deleted: number;
};

/**
 * Deletes batches while the journal is over its size limit or the budget
 * ends, recording the rows deleted in `progress`. Expired rows go at one
 * batch per scheduled run, and a retry run (`ageBatch` false) deletes none by
 * age, so a wrong clock cannot delete more than one batch a minute. The
 * writer is free again before each yield. Interruption lands between
 * batches: a batch in progress runs to its end.
 */
const pruneBatches = (
  store: EventPrunerStore,
  started: bigint,
  progress: Progress,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const batch = yield* store.pruneEventJournalBatch({
      // A cutoff of 0 expires nothing, so a retry run deletes by size alone.
      cutoffMs: progress.ageBatch ? now - retentionMaxAgeMs : 0,
      limit: BATCH_LIMIT,
      maxBytes: retentionMaxBytes,
    });
    progress.checkpointFailed ||= batch.checkpointFailed;
    progress.deleted += batch.deleted;
    if (!batch.more || !batch.bySize) return;
    yield* Effect.sleep(YIELD);
    const elapsed = (yield* Clock.monotonicTimeNanos) - started;
    if (elapsed < BUDGET_NANOS) yield* pruneBatches(store, started, progress);
  });

/** One warning per run for failed checkpoints, also when the run errors. */
const warnCheckpointFailed = (progress: Progress) =>
  progress.checkpointFailed
    ? Effect.logWarning("maia.node.event_journal_checkpoint_failed")
    : Effect.void;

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
  ageBatch = true,
): Effect.Effect<boolean, NodeRuntimeError> =>
  Clock.monotonicTimeNanos.pipe(
    Effect.flatMap((started) =>
      Effect.gen(function* () {
        const progress: Progress = {
          ageBatch,
          checkpointFailed: false,
          deleted: 0,
        };
        yield* pruneBatches(store, started, progress).pipe(
          Effect.ensuring(Effect.suspend(() => warnCheckpointFailed(progress))),
        );
        if (progress.deleted === 0 && !blockedBefore) return false;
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
  /** Whether this run may delete one batch of expired rows, on scheduled runs. */
  readonly age: boolean;
  readonly blocked: boolean;
  readonly delay: Duration.Duration;
  readonly retried: boolean;
};

/**
 * The next delay: 10 s while over a limit; otherwise 60 s, except that a
 * blocked checkpoint gets one 10 s retry once the limits hold.
 */
const paced = (blocked: boolean, over: boolean, retried: boolean): Pace => {
  if (over) return { age: false, blocked, delay: RETRY_DELAY, retried: false };
  if (blocked && !retried)
    return { age: false, blocked, delay: RETRY_DELAY, retried: true };
  return { age: true, blocked, delay: IDLE_DELAY, retried: blocked && retried };
};

const failed: Pace = {
  age: false,
  blocked: true,
  delay: RETRY_DELAY,
  retried: false,
};

const step = (store: EventPrunerStore, pace: Pace) =>
  runEventPrunerOnce(store, pace.blocked, pace.age).pipe(
    Effect.flatMap((blocked) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) => store.readEventRetention(now)),
        Effect.map((retention) =>
          paced(blocked, isOverSize(retention), pace.retried),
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
  loop(store, { age: true, blocked: false, delay: IDLE_DELAY, retried: false });

/**
 * Starts the pruner in the Node's scope when the Node opted in with
 * `node.event_retention = "prune"`. Closing the scope interrupts it and waits
 * for the batch in progress before the database closes. The setting comes
 * first, so under `keep` nothing exists, schedules or runs.
 */
export const startEventPruner = (
  store: EventPrunerStore,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.flatMap(CurrentNodeSettings, ({ eventRetention }) =>
    eventRetention === "prune"
      ? Effect.asVoid(Effect.forkScoped(runEventPruner(store)))
      : Effect.void,
  );
