import type { DatabaseSync } from "node:sqlite";

import { type Connection, connectionSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";

import { nullValue } from "./contract.js";

const connectionRowSchema = Schema.Struct({
  configRootKind: Schema.Literals(["maia-managed", "system-default"]),
  configRootPath: Schema.NullOr(Schema.String),
  connectionId: Schema.String,
  createdAt: Schema.String,
  executor: Schema.Literals(["claude-code", "codex-cli"]),
  limitedUntil: Schema.NullOr(Schema.String),
  maxConcurrentSessions: Schema.Number,
  name: Schema.String,
  revision: Schema.Number,
  sequence: Schema.Number,
  state: Schema.Literals(["disabled", "enabled"]),
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(connectionRowSchema, {
  onExcessProperty: "error",
});

export const connectionColumns = [
  "sequence",
  "connection_id AS connectionId",
  "name",
  "executor",
  "config_root_kind AS configRootKind",
  "config_root_path AS configRootPath",
  "state",
  "max_concurrent_sessions AS maxConcurrentSessions",
  "limited_until AS limitedUntil",
  "revision",
  "created_at AS createdAt",
  "updated_at AS updatedAt",
].join(", ");

export type StoredConnection = {
  readonly connection: Connection;
  readonly sequence: number;
};

const projectRow = (row: typeof connectionRowSchema.Type): Connection =>
  connectionSchema.parse({
    configRoot:
      row.configRootKind === "maia-managed"
        ? { kind: "maia-managed", path: row.configRootPath }
        : { kind: "system-default" },
    connectionId: row.connectionId,
    createdAt: row.createdAt,
    executor: row.executor,
    limitedUntil: row.limitedUntil ?? nullValue,
    maxConcurrentSessions: row.maxConcurrentSessions,
    name: row.name,
    revision: String(row.revision),
    schemaVersion: "maia.connection/v1",
    state: row.state,
    updatedAt: row.updatedAt,
  });

export const decodeStoredConnection = (value: unknown): StoredConnection => {
  try {
    const row = decodeRow(value);
    return { connection: projectRow(row), sequence: row.sequence };
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "A stored connection record is invalid.",
    );
  }
};

export const findStoredConnection = (
  database: DatabaseSync,
  connectionId: string,
): StoredConnection | undefined => {
  const row = database
    .prepare(
      `SELECT ${connectionColumns} FROM connections WHERE connection_id = ?`,
    )
    .get(connectionId);
  return row === undefined ? undefined : decodeStoredConnection(row);
};

export const requireStoredConnection = (
  database: DatabaseSync,
  connectionId: string,
): StoredConnection => {
  const stored = findStoredConnection(database, connectionId);
  if (stored === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The connection does not exist.",
    );
  return stored;
};

/** Synchronous read for storage transactions that bind a Session to an account. */
export const readStoredConnection = (
  database: DatabaseSync,
  connectionId: string,
): Connection => requireStoredConnection(database, connectionId).connection;
