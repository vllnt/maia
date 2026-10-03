import type { DatabaseSync } from "node:sqlite";

/** A stored Session or turn failure the protocol cannot carry. */
export type UnreadableFailure = {
  readonly id: string;
  readonly kind: "session" | "turn";
};

type Reporter = (failure: UnreadableFailure) => void;

type Ledger = {
  readonly report: Reporter;
  /** Records already reported, so a polled read warns once per record. */
  readonly seen: Set<string>;
};

/**
 * Storage reads run synchronously and receive the database handle alone, so the
 * handle's owner, the Node database resource, registers where reports go.
 */
const ledgers = new WeakMap<DatabaseSync, Ledger>();

/** Sends each record's report to `report`, once, from every read on `database`. */
export const reportUnreadableFailures = (
  database: DatabaseSync,
  report: Reporter,
): void => {
  ledgers.set(database, { report, seen: new Set() });
};

/** Notes a record whose stored failure a read dropped; a handle with no owner drops the note. */
export const noteUnreadableFailure = (
  database: DatabaseSync,
  failure: UnreadableFailure,
): void => {
  const ledger = ledgers.get(database);
  const key = `${failure.kind}:${failure.id}`;
  if (ledger === undefined || ledger.seen.has(key)) return;
  ledger.seen.add(key);
  ledger.report(failure);
};
