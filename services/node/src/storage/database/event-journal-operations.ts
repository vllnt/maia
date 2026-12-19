import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Ref, type Semaphore } from "effect";

import {
  checkpointPassive,
  checkpointTruncateWithoutWaiting,
  type EventPrunerStore,
  type EventRetention,
  type PruneBatch,
  type PruneInput,
  pruneOldest,
  type PruneSteps,
  readEventRetention,
} from "../../events/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../journal/index.js";

/** The journal's retention state for `node status`. */
export type EventJournalHealth = EventRetention & {
  /** True when the last end-of-run checkpoint found a reader holding the log; absent until one ran. */
  readonly checkpointBlocked?: boolean;
};

export type EventJournalStatus = {
  /** The last end-of-run checkpoint, once one ran. */
  readonly checkpoint: Ref.Ref<{ readonly blocked?: boolean }>;
  /** Retention state now; none when the connection has closed or the counters are missing. */
  readonly health: (nowMs: number) => Option.Option<EventJournalHealth>;
};

export const makeEventJournalStatus = (
  database: DatabaseSync,
): EventJournalStatus => {
  const checkpoint = Ref.makeUnsafe<{ readonly blocked?: boolean }>({});
  return {
    checkpoint,
    health: (nowMs) => {
      if (!database.isOpen) return Option.none();
      const { blocked } = Ref.getUnsafe(checkpoint);
      // Missing counters, or a schema older than migration 74, read as unavailable, never as zeros.
      return Option.liftThrowable(() =>
        readEventRetention(database, nowMs),
      )().pipe(
        Option.map((retention) => ({
          ...retention,
          ...(blocked === undefined ? {} : { checkpointBlocked: blocked }),
        })),
      );
    },
  };
};

const prunedThenCheckpointed = (
  database: DatabaseSync,
  input: PruneInput,
  steps?: PruneSteps,
): PruneBatch => {
  const result = pruneOldest(database, input, steps);
  try {
    checkpointPassive(database);
    return { ...result, checkpointFailed: false };
  } catch {
    return { ...result, checkpointFailed: true };
  }
};

/** What the journal operations keep and run besides the connection. */
export type EventJournalHooks = {
  readonly status: EventJournalStatus;
  /** The steps each batch runs in its transaction: the Node keeps what its readers need and readies its webhooks. A failure deletes nothing. */
  readonly steps?: Effect.Effect<PruneSteps, NodeRuntimeError>;
};

/** Prune and checkpoint share the Node's single writer, so an append waits for at most one batch. */
export const makeEventJournalDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  { status, steps }: EventJournalHooks,
): EventPrunerStore => {
  const prune = (input: PruneInput, batchSteps?: PruneSteps) =>
    wrapStoreWrite(semaphore, Effect.void, () =>
      prunedThenCheckpointed(database, input, batchSteps),
    );
  return {
    checkpointEventJournal: () =>
      wrapStoreWrite(semaphore, Effect.void, () =>
        checkpointTruncateWithoutWaiting(database),
      ),
    pruneEventJournalBatch: (input) =>
      steps === undefined
        ? prune(input)
        : Effect.flatMap(steps, (batchSteps) => prune(input, batchSteps)),
    readEventRetention: (nowMs) =>
      wrapStoreRead(() => readEventRetention(database, nowMs)),
    recordEventCheckpoint: (blocked) => Ref.set(status.checkpoint, { blocked }),
  };
};
