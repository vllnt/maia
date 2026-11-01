import type { DatabaseSync } from "node:sqlite";

/** True when the log is fully in the main file and no reader held part of it back. */
const completed = (outcome: Record<string, unknown> | undefined): boolean =>
  outcome?.busy === 0 && Number(outcome.log) <= Number(outcome.checkpointed);

/**
 * Moves what readers allow from the WAL into the main file, without waiting.
 * Returns false while a reader still holds part of the log, so the caller
 * retries on its next run. Rollback-journal mode reports `-1` for both counts
 * and completes at once.
 */
export const checkpointPassive = (database: DatabaseSync): boolean =>
  completed(database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get());

/**
 * Resets the WAL file when no reader holds it. A TRUNCATE checkpoint waits for
 * readers up to the busy timeout, and `DatabaseSync` would stall the Node's
 * JS thread for that long. The timeout drops to 0 for this one synchronous
 * call and returns to the connection's own value when the call ends, success or failure, with no yield between.
 */
export const checkpointTruncateWithoutWaiting = (
  database: DatabaseSync,
): boolean => {
  const incoming = Number(
    database.prepare("PRAGMA busy_timeout").get()?.timeout,
  );
  database.exec("PRAGMA busy_timeout = 0");
  try {
    return completed(database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
  } finally {
    database.exec(`PRAGMA busy_timeout = ${String(incoming)}`);
  }
};
