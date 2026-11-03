import type { DatabaseSync } from "node:sqlite";

import { discardBeforeCommit, runBeforeCommit } from "./before-commit.js";

const retire = (database: DatabaseSync): void => {
  try {
    database.close();
  } catch {
    // A connection that will not close stays unusable for the caller either way.
  }
};

/**
 * Ends a failed transaction. SQLite ends a transaction on its own after some
 * failures (a full disk, an I/O error), so the rollback skips a transaction that
 * already ended. If the rollback fails, the connection sits inside an abandoned
 * transaction and a later savepoint would join it and report success without
 * committing. The connection closes instead, which makes SQLite roll back and
 * every later call fail with "database is not open". The rollback failure
 * becomes the cause of the original error, which the caller still sees.
 */
const settleFailure = (database: DatabaseSync, error: unknown): void => {
  discardBeforeCommit(database);
  if (!database.isTransaction) return;
  try {
    database.exec("ROLLBACK");
  } catch (error_) {
    retire(database);
    if (error instanceof Error && !("cause" in error))
      Object.defineProperty(error, "cause", {
        configurable: true,
        value: error_,
      });
  }
};

/**
 * The one place a write transaction begins. `BEGIN IMMEDIATE` takes the write
 * lock before `body` runs, so a read in the body never goes stale and the
 * body samples the clock after the lock. `body` returns, and the transaction
 * runs the before-commit hooks and commits; `body` throws, and the transaction rolls back and the error
 * propagates with its code unchanged. If the rollback fails, the
 * connection closes instead (see settleFailure).
 */
export const inImmediateTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  // A note left by an owner that committed without hooks never reaches this transaction.
  discardBeforeCommit(database);
  try {
    const value = body();
    runBeforeCommit(database);
    database.exec("COMMIT");
    return value;
  } catch (error) {
    settleFailure(database, error);
    throw error;
  }
};
