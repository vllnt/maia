import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The one SQLite connection the relay storage reads and writes. */
export type RelayDatabase = DatabaseSync;

export const MAXIMUM_IN_FLIGHT_RELAYS = 1024;

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export const authorityConflict = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("storage_conflict", message, true);

export const pendingPreviewCount = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      `SELECT count(*) AS value FROM voice_pi_relay_previews
       WHERE consumed_at_ms IS NULL`,
    )
    .get() as undefined | { readonly value?: bigint | number };
  const value = row?.value;
  const count = typeof value === "bigint" ? Number(value) : value;
  if (count === undefined || !Number.isSafeInteger(count) || count < 0)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The pending voice Pi relay preview count is invalid.",
    );
  return count;
};

export const readManagedMetadata = (
  database: DatabaseSync,
  commandId: string,
) =>
  database
    .prepare(
      `SELECT managed_metadata_json AS metadata,
    managed_confirmation_digest AS confirmation, managed_receipt_json AS receipt
    FROM voice_pi_relay_previews WHERE command_id = ?`,
    )
    .get(commandId) as {
    confirmation: null | string;
    metadata: null | string;
    receipt: null | string;
  };

export const requireDispatchCapacity = (database: DatabaseSync): void => {
  const row = database
    .prepare(
      `SELECT count(*) AS value FROM voice_pi_relays
       WHERE phase = 'dispatching'`,
    )
    .get() as undefined | { readonly value?: bigint | number };
  if (row !== undefined && Number(row.value) < MAXIMUM_IN_FLIGHT_RELAYS) return;
  throw authorityConflict("The voice Pi relay dispatch capacity is exhausted.");
};
