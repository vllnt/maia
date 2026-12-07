import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MCP_SERVER_SCHEMA_VERSION,
  type McpServerRecord,
  mcpServerRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { decodeJsonObject } from "../canonical-json/index.js";

const serverRowSchema = Schema.Struct({
  actorId: Schema.String,
  createdAt: Schema.String,
  name: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  transportJson: Schema.String,
  updatedAt: Schema.String,
});
const decodeServerRow = Schema.decodeUnknownSync(serverRowSchema);
const countRowSchema = Schema.Struct({ count: Schema.BigInt });

const SERVER_SELECT = `SELECT name, actor_id AS actorId,
  transport_json AS transportJson, state, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM mcp_servers`;

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

/** Decodes one server row; a malformed row fails closed. */
const serverFromRow = (row: unknown): McpServerRecord => {
  const { revision, transportJson, ...value } = decodeServerRow(row);
  return mcpServerRecordSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: MCP_SERVER_SCHEMA_VERSION,
    transport: decodeJsonObject(transportJson),
  });
};

/** The server under a name, active or removed; none when the name was never added. */
export const readServer = (
  database: DatabaseSync,
  name: string,
): McpServerRecord | undefined => {
  const row = statement(database, `${SERVER_SELECT} WHERE name = ?`).get(name);
  return row === undefined ? undefined : serverFromRow(row);
};

/** Every active server, by name. */
export const listActiveServers = (
  database: DatabaseSync,
): readonly McpServerRecord[] =>
  statement(database, `${SERVER_SELECT} WHERE state = 'active' ORDER BY name`)
    .all()
    .map(serverFromRow);

export const countActiveServers = (database: DatabaseSync): number =>
  Number(
    Schema.decodeUnknownSync(countRowSchema)(
      statement(
        database,
        "SELECT COUNT(*) AS count FROM mcp_servers WHERE state = 'active'",
      ).get(),
    ).count,
  );

/** The active servers among `names`, in their order; a name not active drops out. */
export const activeServersNamed = (
  database: DatabaseSync,
  names: readonly string[],
): readonly McpServerRecord[] =>
  names.flatMap((name) => {
    const server = readServer(database, name);
    return server?.state === "active" ? [server] : [];
  });
