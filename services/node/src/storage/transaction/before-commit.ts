import type { DatabaseSync } from "node:sqlite";

/** What a hook learns about the transaction it runs in. */
export type BeforeCommitContext = {
  /** The last command that wrote its receipt in the transaction, if any. */
  readonly commandId?: string;
};

type BeforeCommitHook = (
  database: DatabaseSync,
  context: BeforeCommitContext,
) => void;

const hooksOf = new WeakMap<DatabaseSync, Set<BeforeCommitHook>>();
const discardersOf = new WeakMap<
  DatabaseSync,
  Set<(database: DatabaseSync) => void>
>();
const commandOf = new WeakMap<DatabaseSync, string>();

/**
 * Registers a hook that runs once at the end of each write transaction on
 * this connection, after the last write and before the commit. Registering
 * the same function again has no effect. A hook that keeps state outside
 * SQLite passes `discard`, which runs when the transaction rolls back, so
 * nothing from the failed transaction reaches the next one.
 */
export const onBeforeCommit = (
  database: DatabaseSync,
  hook: BeforeCommitHook,
  discard?: (database: DatabaseSync) => void,
): void => {
  if (discard !== undefined) {
    const discarders = discardersOf.get(database) ?? new Set();
    discarders.add(discard);
    discardersOf.set(database, discarders);
  }
  const hooks = hooksOf.get(database) ?? new Set<BeforeCommitHook>();
  hooks.add(hook);
  hooksOf.set(database, hooks);
};

/**
 * Records the command that owns the open transaction: the one whose receipt
 * the transaction writes. It replaces any follow-up note made before it.
 */
export const noteTransactionCommand = (
  database: DatabaseSync,
  commandId: string,
): void => {
  commandOf.set(database, commandId);
};

/** Records the command of a follow-up event, unless the transaction has one. */
export const noteFollowUpCommand = (
  database: DatabaseSync,
  commandId: string,
): void => {
  if (!commandOf.has(database)) commandOf.set(database, commandId);
};

/**
 * Runs the registered hooks inside the open transaction, then forgets the
 * noted command. A transaction owner calls this right before it commits. A
 * hook that throws fails the transaction.
 */
export const runBeforeCommit = (database: DatabaseSync): void => {
  const commandId = commandOf.get(database);
  commandOf.delete(database);
  const context: BeforeCommitContext =
    commandId === undefined ? {} : { commandId };
  hooksOf.get(database)?.forEach((hook) => {
    hook(database, context);
  });
};

/**
 * Forgets the noted command and everything the hooks kept for the open
 * transaction. A transaction owner calls this when it rolls back.
 */
export const discardBeforeCommit = (database: DatabaseSync): void => {
  commandOf.delete(database);
  discardersOf.get(database)?.forEach((discard) => {
    discard(database);
  });
};
