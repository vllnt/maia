import type { DatabaseSync } from "node:sqlite";

import { type ConnectionUsage, connectionUsageSchema } from "@maiaos/protocol";

import { requireStoredConnection } from "./records.js";

/**
 * Stores Node's latest observation of a vendor account beside the record.
 * The record's revision does not move: usage is a report, not a change an
 * operator made.
 */
export const writeConnectionUsage = (
  database: DatabaseSync,
  connectionId: string,
  usage: ConnectionUsage,
): void => {
  requireStoredConnection(database, connectionId);
  const json = JSON.stringify(connectionUsageSchema.parse(usage));
  database
    .prepare(
      `INSERT INTO connection_usage(connection_id, checked_at, usage_json)
       VALUES (?, ?, ?)
       ON CONFLICT(connection_id) DO UPDATE SET
         checked_at = excluded.checked_at, usage_json = excluded.usage_json`,
    )
    .run(connectionId, usage.checkedAt, json);
};
