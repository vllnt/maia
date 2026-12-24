import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  sessionAcceptsModel,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/protocol";
import {
  type Connection,
  CONNECTION_SCHEMA_VERSION,
  connectionSchema,
  connectionUsageSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { nullValue } from "./contract.js";

const connectionRowSchema = Schema.Struct({
  configRootKind: Schema.Literals(["maia-managed", "system-default"]),
  configRootPath: Schema.NullOr(Schema.String),
  connectionId: Schema.String,
  createdAt: Schema.String,
  endpointHost: Schema.NullOr(Schema.String),
  executor: Schema.Literals(VENDOR_EXECUTOR_IDS),
  gatewayBaseUrl: Schema.NullOr(Schema.String),
  gatewayKeyEnv: Schema.NullOr(Schema.String),
  limitedUntil: Schema.NullOr(Schema.String),
  maxConcurrentSessions: Schema.Number,
  name: Schema.String,
  revision: Schema.Number,
  sequence: Schema.Number,
  state: Schema.Literals(["disabled", "enabled"]),
  updatedAt: Schema.String,
  usageJson: Schema.NullOr(Schema.String),
});
const decodeRow = Schema.decodeUnknownSync(connectionRowSchema, {
  onExcessProperty: "error",
});

export const connectionColumns = [
  "connections.sequence",
  "connections.connection_id AS connectionId",
  "connections.name",
  "connections.executor",
  "connections.config_root_kind AS configRootKind",
  "connections.config_root_path AS configRootPath",
  "connections.endpoint_host AS endpointHost",
  "connections.state",
  "connections.max_concurrent_sessions AS maxConcurrentSessions",
  "connections.limited_until AS limitedUntil",
  "connections.revision",
  "connections.created_at AS createdAt",
  "connections.updated_at AS updatedAt",
  "connection_usage.usage_json AS usageJson",
  "connection_gateways.base_url AS gatewayBaseUrl",
  "connection_gateways.key_env AS gatewayKeyEnv",
].join(", ");
/**
 * The record joined to Node's latest usage snapshot of the account, if any,
 * and to the gateway marker that makes a row a gateway Connection.
 */
export const connectionTable = `connections
  LEFT JOIN connection_usage USING (connection_id)
  LEFT JOIN connection_gateways USING (connection_id)`;

export type StoredConnection = {
  readonly connection: Connection;
  readonly sequence: number;
};

/** A gateway row's stored executor is a placeholder (v45); the marker decides. */
const kindFields = (row: typeof connectionRowSchema.Type) =>
  row.gatewayBaseUrl === null
    ? { executor: row.executor }
    : {
        executor: "gateway",
        gateway: {
          baseUrl: row.gatewayBaseUrl,
          ...(row.gatewayKeyEnv === null ? {} : { keyEnv: row.gatewayKeyEnv }),
        },
      };

const projectRow = (row: typeof connectionRowSchema.Type): Connection =>
  connectionSchema.parse({
    configRoot:
      row.configRootKind === "maia-managed"
        ? { kind: "maia-managed", path: row.configRootPath }
        : { kind: "system-default" },
    connectionId: row.connectionId,
    createdAt: row.createdAt,
    ...(row.endpointHost === null
      ? {}
      : { endpoint: { credential: "cli-config", host: row.endpointHost } }),
    ...kindFields(row),
    limitedUntil: row.limitedUntil ?? nullValue,
    maxConcurrentSessions: row.maxConcurrentSessions,
    name: row.name,
    revision: String(row.revision),
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    state: row.state,
    updatedAt: row.updatedAt,
    ...(row.usageJson === null
      ? {}
      : { usage: connectionUsageSchema.parse(JSON.parse(row.usageJson)) }),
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
      `SELECT ${connectionColumns} FROM ${connectionTable} WHERE connection_id = ?`,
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

/** What a Session, an Agent or a Routine template asks of an account. */
export type AccountRequest = {
  readonly executor?: string;
  readonly model?: string;
};

const unservable = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

/**
 * The executor a request runs on the account, whatever the account's state: a
 * gateway serves any executor, so the request names one, and any model; a
 * vendor account serves its own executor, with a model when its kind takes
 * one (`SESSION_MODEL_PASSING`), and its CLI decides whether it serves it. A request
 * the account can never serve fails as `configuration_invalid`.
 */
export const servedExecutor = (
  connection: Connection,
  request: AccountRequest,
): string => {
  if (connection.executor === "gateway") {
    if (request.executor === undefined)
      throw unservable(
        "A gateway connection serves any executor: name one with 'executor' (--harness).",
      );
    return request.executor;
  }
  if (
    request.executor !== undefined &&
    request.executor !== connection.executor
  )
    throw unservable(
      `The connection is a ${connection.executor} account, not ${request.executor}.`,
    );
  if (request.model !== undefined && !sessionAcceptsModel(connection.executor))
    throw unservable(
      `The ${connection.executor} executor takes no model; it uses its own default.`,
    );
  return connection.executor;
};

/** The executor a Session or an Agent binds on an enabled account. */
export const requireBindableAccount = (
  database: DatabaseSync,
  request: AccountRequest & { readonly connectionId: string },
): string => {
  const connection = readStoredConnection(database, request.connectionId);
  if (connection.state !== "enabled")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The executor connection is disabled. Enable the connection or choose another one.",
    );
  return servedExecutor(connection, request);
};

/** Every vendor account of one executor kind, oldest first, with its usage snapshot; never a gateway. */
export const listStoredExecutorConnections = (
  database: DatabaseSync,
  executor: string,
): readonly Connection[] =>
  database
    .prepare(
      `SELECT ${connectionColumns} FROM ${connectionTable}
       WHERE connections.executor = ? AND connection_gateways.connection_id IS NULL
       ORDER BY connections.sequence`,
    )
    .all(executor)
    .map((row) => decodeStoredConnection(row).connection);

/** The system-default Connection of one executor and the default name a new one would take. */
export type SystemSetupState = {
  readonly existing?: Connection;
  readonly freeName?: string;
};

const defaultNames = (executor: Connection["executor"]): readonly string[] =>
  executor === EXECUTOR_IDS.claudeCode
    ? ["claude", "claude-system"]
    : ["codex", "codex-system"];

export const readSystemSetupState = (
  database: DatabaseSync,
  executor: Connection["executor"],
): SystemSetupState => {
  const existing = listStoredExecutorConnections(database, executor).find(
    (connection) => connection.configRoot.kind === "system-default",
  );
  if (existing !== undefined) return { existing };
  const taken = database.prepare("SELECT 1 FROM connections WHERE name = ?");
  const freeName = defaultNames(executor).find(
    (name) => taken.get(name) === undefined,
  );
  return freeName === undefined ? {} : { freeName };
};
