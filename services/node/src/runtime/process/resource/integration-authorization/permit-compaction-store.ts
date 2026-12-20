import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { storedRowDecoder } from "../../../../storage/schema/index.js";

import {
  type PermitTerminalReason,
  permitTerminalReasonSchema,
  type VendorIntegration,
} from "./contract.js";
import { MAX_TERMINAL_PERMITS, TERMINAL_RETENTION_MS } from "./policy.js";

const SELECT_AGED_TERMINAL_SQL = `SELECT
  authorization_revision AS authorizationRevision,
  sequence AS sequence,
  terminal_reason AS terminalReason
FROM integration_authorization_permits
WHERE integration = ? AND state = 'terminal' AND terminal_at_ms < ?
ORDER BY terminal_at_ms ASC, sequence ASC`;

const COUNT_TERMINAL_SQL = `SELECT COUNT(*) AS value
  FROM integration_authorization_permits
  WHERE integration = ? AND state = 'terminal'`;

const SELECT_OVERFLOW_TERMINAL_SQL = `SELECT
  authorization_revision AS authorizationRevision,
  sequence AS sequence,
  terminal_reason AS terminalReason
FROM integration_authorization_permits
WHERE integration = ? AND state = 'terminal'
ORDER BY terminal_at_ms ASC, sequence ASC
LIMIT ?`;

const UPSERT_PERMIT_ROLLUP_SQL = `INSERT INTO integration_authorization_permit_rollups(
  integration, authorization_revision, terminal_reason, count
) VALUES (?, ?, ?, ?)
ON CONFLICT(integration, authorization_revision, terminal_reason)
DO UPDATE SET count = count + excluded.count`;

const DELETE_PERMIT_SEQUENCE_SQL =
  "DELETE FROM integration_authorization_permits WHERE sequence = ?";

const terminalPermitRowSchema = Schema.Struct({
  authorizationRevision: Schema.Number,
  sequence: Schema.Number,
  terminalReason: permitTerminalReasonSchema,
});
const decodeTerminalPermitRow = storedRowDecoder(terminalPermitRowSchema, {
  key: "sequence",
  table: "integration_authorization_permits",
});

type TerminalPermitRow = typeof terminalPermitRowSchema.Type;

type TerminalRollupEntry = {
  count: number;
  readonly reason: PermitTerminalReason;
  readonly revision: number;
};

const groupTerminalRows = (
  rows: readonly TerminalPermitRow[],
): Map<string, TerminalRollupEntry> => {
  const grouped = new Map<string, TerminalRollupEntry>();
  rows.forEach((row) => {
    const key = `${String(row.authorizationRevision)}:${row.terminalReason}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, {
        count: 1,
        reason: row.terminalReason,
        revision: row.authorizationRevision,
      });
      return;
    }
    existing.count += 1;
  });
  return grouped;
};

const upsertPermitRollups = (
  database: DatabaseSync,
  integration: VendorIntegration,
  grouped: Map<string, TerminalRollupEntry>,
): void => {
  const upsert = database.prepare(UPSERT_PERMIT_ROLLUP_SQL);
  grouped.forEach((entry) => {
    upsert.run(integration, entry.revision, entry.reason, entry.count);
  });
};

const deleteTerminalRows = (
  database: DatabaseSync,
  rows: readonly TerminalPermitRow[],
): void => {
  const deleteTerminal = database.prepare(DELETE_PERMIT_SEQUENCE_SQL);
  rows.forEach((row) => {
    deleteTerminal.run(row.sequence);
  });
};

const selectTerminalRows = (
  database: DatabaseSync,
  query: string,
  values: readonly (number | string)[],
): readonly TerminalPermitRow[] =>
  database
    .prepare(query)
    .all(...values)
    .map((row) => decodeTerminalPermitRow(row));

const evictTerminalRows = (
  database: DatabaseSync,
  integration: VendorIntegration,
  rows: readonly TerminalPermitRow[],
): void => {
  if (rows.length === 0) {
    return;
  }
  upsertPermitRollups(database, integration, groupTerminalRows(rows));
  deleteTerminalRows(database, rows);
};

const countTerminalPermits = (
  database: DatabaseSync,
  integration: VendorIntegration,
): number =>
  (
    database.prepare(COUNT_TERMINAL_SQL).get(integration) as {
      readonly value: number;
    }
  ).value;

const evictAgedTerminalPermits = (
  database: DatabaseSync,
  integration: VendorIntegration,
  cutoffMs: number,
): void => {
  evictTerminalRows(
    database,
    integration,
    selectTerminalRows(database, SELECT_AGED_TERMINAL_SQL, [
      integration,
      cutoffMs,
    ]),
  );
};

const evictOverflowTerminalPermits = (
  database: DatabaseSync,
  integration: VendorIntegration,
  count: number,
): void => {
  evictTerminalRows(
    database,
    integration,
    selectTerminalRows(database, SELECT_OVERFLOW_TERMINAL_SQL, [
      integration,
      count - MAX_TERMINAL_PERMITS,
    ]),
  );
};

/** Compacts one integration's terminal permits; each vendor keeps its own cap. */
export const compactTerminalPermits = (
  database: DatabaseSync,
  input: {
    readonly integration: VendorIntegration;
    readonly recordedAtMs: number;
  },
): void => {
  evictAgedTerminalPermits(
    database,
    input.integration,
    input.recordedAtMs - TERMINAL_RETENTION_MS,
  );
  const count = countTerminalPermits(database, input.integration);
  if (count <= MAX_TERMINAL_PERMITS) {
    return;
  }
  evictOverflowTerminalPermits(database, input.integration, count);
};
