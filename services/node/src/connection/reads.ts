import {
  type ConnectionListParameters,
  connectionListResultSchema,
  connectionShowResultSchema,
} from "@maiaos/protocol";

import type { ConnectionStoreContext } from "./contract.js";
import {
  connectionColumns,
  decodeStoredConnection,
  requireStoredConnection,
} from "./records.js";

export const showConnection = (
  context: ConnectionStoreContext,
  connectionId: string,
) =>
  connectionShowResultSchema.parse({
    connection: requireStoredConnection(context.database, connectionId)
      .connection,
    method: "connection.show",
  });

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
      `SELECT ${connectionColumns} FROM connections WHERE sequence > ? ORDER BY sequence LIMIT ?`,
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
