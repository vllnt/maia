import type { DatabaseSync } from "node:sqlite";

import { type ConnectionUsage, connectionUsageSchema } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { requireStoredConnection } from "./records/index.js";

/**
 * Stores Node's latest observation of a vendor account beside the record.
 * The record's revision does not move: usage is a report, not a change an
 * operator made. A gateway reports no account usage, so it stores none.
 */
export const writeConnectionUsage = (
  database: DatabaseSync,
  connectionId: string,
  usage: ConnectionUsage,
): void => {
  const { connection } = requireStoredConnection(database, connectionId);
  if (connection.executor === "gateway")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "A gateway connection keeps no account usage.",
    );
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
