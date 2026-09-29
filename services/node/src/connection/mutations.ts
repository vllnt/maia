import { join } from "node:path";

import {
  type Connection,
  type ConnectionCreateParameters,
  connectionCreateResultSchema,
  connectionSchema,
  type ConnectionStateSetParameters,
  connectionStateSetResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal.js";

import {
  CONNECTION_AGGREGATE_TYPE,
  type ConnectionMutationRequest,
  type ConnectionStoreContext,
  nullValue,
} from "./contract.js";
import { connectionCommandIdentity } from "./identity.js";
import { requireStoredConnection } from "./records.js";

/** A small default keeps subscription accounts within ordinary usage. */
export const DEFAULT_CONNECTION_SESSIONS = 2;

type Prepared = {
  readonly apply: () => void;
  readonly connection: Connection;
  readonly eventType: string;
  readonly expectedRevision: bigint;
};

const requireUniqueCreation = (
  context: ConnectionStoreContext,
  input: ConnectionCreateParameters,
): void => {
  const clash = context.database
    .prepare(
      `SELECT 1 FROM connections WHERE name = ?
       OR (? = 'system-default' AND config_root_kind = 'system-default' AND executor = ?)`,
    )
    .get(input.name, input.configRootKind, input.executor);
  if (clash !== undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A connection with this name, or a system-default connection for this executor, already exists.",
    );
};

const creationRecord = (
  context: ConnectionStoreContext,
  input: ConnectionCreateParameters,
): Connection => {
  const connectionId = context.newConnectionId();
  return connectionSchema.parse({
    configRoot:
      input.configRootKind === "maia-managed"
        ? {
            kind: "maia-managed",
            path: join(context.accountsDirectory, connectionId),
          }
        : { kind: "system-default" },
    connectionId,
    createdAt: context.now,
    executor: input.executor,
    limitedUntil: nullValue,
    maxConcurrentSessions:
      input.maxConcurrentSessions ?? DEFAULT_CONNECTION_SESSIONS,
    name: input.name,
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: context.now,
  });
};
const insertConnection = (
  context: ConnectionStoreContext,
  connection: Connection,
): void => {
  context.database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind, config_root_path, state, max_concurrent_sessions, limited_until, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`,
    )
    .run(
      connection.connectionId,
      connection.name,
      connection.executor,
      connection.configRoot.kind,
      connection.configRoot.kind === "maia-managed"
        ? connection.configRoot.path
        : nullValue,
      connection.state,
      connection.maxConcurrentSessions,
      connection.createdAt,
      connection.updatedAt,
    );
};
const prepareCreation = (
  context: ConnectionStoreContext,
  input: ConnectionCreateParameters,
): Prepared => {
  requireUniqueCreation(context, input);
  const connection = creationRecord(context, input);
  return {
    apply: () => {
      requireUniqueCreation(context, input);
      insertConnection(context, connection);
    },
    connection,
    eventType: "connection.created",
    expectedRevision: 0n,
  };
};

const staleConnection = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The connection changed since the expected revision.",
    true,
  );
const updateState = (
  context: ConnectionStoreContext,
  next: Connection,
  expectedRevision: string,
): void => {
  const changed = context.database
    .prepare(
      `UPDATE connections SET state = ?, revision = revision + 1, updated_at = ?
       WHERE connection_id = ? AND revision = ?`,
    )
    .run(
      next.state,
      next.updatedAt,
      next.connectionId,
      Number(expectedRevision),
    );
  if (changed.changes !== 1) throw staleConnection();
};
const prepareStateChange = (
  context: ConnectionStoreContext,
  input: ConnectionStateSetParameters,
): Prepared => {
  const { connection } = requireStoredConnection(
    context.database,
    input.connectionId,
  );
  if (connection.revision !== input.expectedRevision) throw staleConnection();
  const next = connectionSchema.parse({
    ...connection,
    revision: (BigInt(connection.revision) + 1n).toString(),
    state: input.state,
    updatedAt: context.now,
  });
  return {
    apply: () => {
      updateState(context, next, input.expectedRevision);
    },
    connection: next,
    eventType: "connection.state.changed",
    expectedRevision: BigInt(input.expectedRevision),
  };
};

const journalInput = (
  identity: ReturnType<typeof connectionCommandIdentity>,
  prepared: Prepared,
): PersistedCommand => ({
  ...identity,
  aggregateId: prepared.connection.connectionId,
  aggregateType: CONNECTION_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    connectionId: prepared.connection.connectionId,
    executor: prepared.connection.executor,
    state: prepared.connection.state,
  }),
  eventType: prepared.eventType,
  expectedRevision: prepared.expectedRevision,
  resultJson: JSON.stringify(prepared.connection),
  targetId: prepared.connection.connectionId,
  targetType: CONNECTION_AGGREGATE_TYPE,
});

const resultFromCommand = (
  request: ConnectionMutationRequest,
  commandId: string,
  persisted: PersistedCommandResult,
) => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const common = {
    commandId,
    connection: connectionSchema.parse(JSON.parse(persisted.resultJson)),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  };
  return request.method === "connection.create"
    ? connectionCreateResultSchema.parse({
        ...common,
        method: request.method,
      })
    : connectionStateSetResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
        method: request.method,
      });
};

export const mutateConnection = (
  context: ConnectionStoreContext,
  request: ConnectionMutationRequest,
) => {
  const identity = connectionCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined)
    return resultFromCommand(request, identity.commandId, existing);
  const prepared =
    request.method === "connection.create"
      ? prepareCreation(context, request.parameters)
      : prepareStateChange(context, request.parameters);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: journalInput(identity, prepared),
    mutate: prepared.apply,
    recordedAt: context.now,
  });
  return resultFromCommand(request, identity.commandId, persisted);
};
