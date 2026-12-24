import {
  type ConnectionListParameters,
  connectionListResultSchema,
  connectionShowResultSchema,
  connectionUsageShowResultSchema,
} from "@maiaos/protocol";

import type { ConnectionStoreContext } from "../records/index.js";
import {
  connectionColumns,
  connectionTable,
  decodeStoredConnection,
  requireStoredConnection,
} from "../records/index.js";

/** Fails with resource_not_found when no stored connection has this identifier. */
export const requireConnection = (
  database: ConnectionStoreContext["database"],
  connectionId: string,
): void => {
  requireStoredConnection(database, connectionId);
};

export const showConnection = (
  context: ConnectionStoreContext,
  connectionId: string,
) =>
  connectionShowResultSchema.parse({
    connection: requireStoredConnection(context.database, connectionId)
      .connection,
    method: "connection.show",
  });

/** The stored snapshot; a record never read reports that instead of windows. */
export const showConnectionUsage = (
  context: ConnectionStoreContext,
  connectionId: string,
) => {
  const { connection } = requireStoredConnection(
    context.database,
    connectionId,
  );
  return connectionUsageShowResultSchema.parse({
    connection:
      connection.usage === undefined
        ? {
            ...connection,
            usage: {
              checkedAt: context.now,
              unavailable: {
                message: "Usage has not been read yet.",
                reason: "probe_failed",
              },
              windows: [],
            },
          }
        : connection,
    method: "connection.usage.show",
  });
};

export const listConnections = (
  context: ConnectionStoreContext,
  input: ConnectionListParameters,
) => {
  const after =
    input.afterCursor === undefined
      ? 0
      : requireStoredConnection(context.database, input.afterCursor).sequence;
  const rows = context.database
    .prepare(
      `SELECT ${connectionColumns} FROM ${connectionTable} WHERE sequence > ? ORDER BY sequence LIMIT ?`,
    )
    .all(after, input.limit + 1)
    .map(decodeStoredConnection);
  const items = rows.slice(0, input.limit).map((row) => row.connection);
  const last = items.at(-1);
  return connectionListResultSchema.parse({
    items,
    method: "connection.list",
    ...(rows.length > input.limit && last !== undefined
      ? { nextCursor: last.connectionId }
      : {}),
  });
};
