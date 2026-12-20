import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { storedRowDecoder } from "../../../storage/schema/index.js";

import {
  type PiRpcPermitTerminalReason,
  piRpcPermitTerminalReasonSchema,
} from "./contract.js";
import {
  PI_RPC_MAX_TERMINAL_PERMITS,
  PI_RPC_TERMINAL_RETENTION_MS,
} from "./policy.js";

const SELECT_AGED_TERMINAL_SQL = `SELECT
  authorization_revision AS authorizationRevision,
  sequence AS sequence, terminal_reason AS terminalReason
FROM pi_rpc_authorization_permits
WHERE state = 'terminal' AND terminal_at_ms < ?
ORDER BY terminal_at_ms ASC, sequence ASC`;

const SELECT_OVERFLOW_TERMINAL_SQL = `SELECT
  authorization_revision AS authorizationRevision,
  sequence AS sequence, terminal_reason AS terminalReason
FROM pi_rpc_authorization_permits
WHERE state = 'terminal'
ORDER BY terminal_at_ms ASC, sequence ASC
LIMIT ?`;

const terminalPermitRowSchema = Schema.Struct({
  authorizationRevision: Schema.Number,
  sequence: Schema.Number,
  terminalReason: piRpcPermitTerminalReasonSchema,
});
const decodeTerminalPermitRow = storedRowDecoder(terminalPermitRowSchema, {
  key: "sequence",
  table: "pi_rpc_authorization_permits",
});

type TerminalPermitRow = typeof terminalPermitRowSchema.Type;

type TerminalRollupEntry = {
  count: number;
  readonly reason: PiRpcPermitTerminalReason;
  readonly revision: number;
};

const selectTerminalRows = (
  database: DatabaseSync,
  query: string,
  value: number,
): readonly TerminalPermitRow[] =>
  database
    .prepare(query)
    .all(value)
    .map((row) => decodeTerminalPermitRow(row));

const groupTerminalRows = (
  rows: readonly TerminalPermitRow[],
): Map<string, TerminalRollupEntry> => {
  const grouped = new Map<string, TerminalRollupEntry>();
  rows.forEach((row) => {
    const key = `${String(row.authorizationRevision)}:${row.terminalReason}`;
    const existing = grouped.get(key);
    if (existing === undefined)
      grouped.set(key, {
        count: 1,
        reason: row.terminalReason,
        revision: row.authorizationRevision,
      });
    else existing.count += 1;
  });
  return grouped;
};

const upsertPermitRollups = (
  database: DatabaseSync,
  grouped: Map<string, TerminalRollupEntry>,
): void => {
  const upsert = database.prepare(
    `INSERT INTO pi_rpc_authorization_permit_rollups(
      authorization_revision, terminal_reason, count
    ) VALUES (?, ?, ?)
    ON CONFLICT(authorization_revision, terminal_reason)
    DO UPDATE SET count = count + excluded.count`,
  );
  grouped.forEach((entry) => {
    upsert.run(entry.revision, entry.reason, entry.count);
  });
};

const evictTerminalRows = (
  database: DatabaseSync,
  rows: readonly TerminalPermitRow[],
): void => {
  if (rows.length === 0) return;
  upsertPermitRollups(database, groupTerminalRows(rows));
  const remove = database.prepare(
    "DELETE FROM pi_rpc_authorization_permits WHERE sequence = ?",
  );
  rows.forEach((row) => {
    remove.run(row.sequence);
  });
};

const countTerminalPermits = (database: DatabaseSync): number =>
  (
    database
      .prepare(
        "SELECT COUNT(*) AS value FROM pi_rpc_authorization_permits WHERE state = 'terminal'",
      )
      .get() as { readonly value: number }
  ).value;

export const compactPiRpcTerminalPermits = (
  database: DatabaseSync,
  recordedAtMs: number,
): void => {
  evictTerminalRows(
    database,
    selectTerminalRows(
      database,
      SELECT_AGED_TERMINAL_SQL,
      recordedAtMs - PI_RPC_TERMINAL_RETENTION_MS,
    ),
  );
  const count = countTerminalPermits(database);
  if (count <= PI_RPC_MAX_TERMINAL_PERMITS) return;
  evictTerminalRows(
    database,
    selectTerminalRows(
      database,
      SELECT_OVERFLOW_TERMINAL_SQL,
      count - PI_RPC_MAX_TERMINAL_PERMITS,
    ),
  );
};
