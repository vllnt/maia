import { join } from "node:path";

import {
  type Connection,
  type ConnectionCapacitySetParameters,
  connectionCapacitySetResultSchema,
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

/** The stored record at the expected revision, advanced by one with the change applied. */
const revisedRecord = (
  context: ConnectionStoreContext,
  input: { readonly connectionId: string; readonly expectedRevision: string },
  change: Partial<Connection>,
): Connection => {
  const { connection } = requireStoredConnection(
    context.database,
    input.connectionId,
  );
  if (connection.revision !== input.expectedRevision) throw staleConnection();
  return connectionSchema.parse({
    ...connection,
    ...change,
    revision: (BigInt(connection.revision) + 1n).toString(),
    updatedAt: context.now,
  });
};

/** Compare-and-set on the revision before `next`: a concurrent change updates no row and fails. */
const updateColumn = (
  context: ConnectionStoreContext,
  column: "max_concurrent_sessions" | "state",
  next: Connection,
): void => {
  const changed = context.database
    .prepare(
      `UPDATE connections SET ${column} = ?, revision = revision + 1, updated_at = ?
       WHERE connection_id = ? AND revision = ?`,
    )
    .run(
      column === "state" ? next.state : next.maxConcurrentSessions,
      next.updatedAt,
      next.connectionId,
      Number(next.revision) - 1,
    );
  if (changed.changes !== 1) throw staleConnection();
};
const prepareStateChange = (
  context: ConnectionStoreContext,
  input: ConnectionStateSetParameters,
): Prepared => {
  const next = revisedRecord(context, input, { state: input.state });
  return {
    apply: () => {
      updateColumn(context, "state", next);
    },
    connection: next,
    eventType: "connection.state.changed",
    expectedRevision: BigInt(input.expectedRevision),
  };
};
const prepareCapacityChange = (
  context: ConnectionStoreContext,
  input: ConnectionCapacitySetParameters,
): Prepared => {
  const next = revisedRecord(context, input, {
    maxConcurrentSessions: input.maxConcurrentSessions,
  });
  return {
    apply: () => {
      updateColumn(context, "max_concurrent_sessions", next);
    },
    connection: next,
    eventType: "connection.capacity.changed",
    expectedRevision: BigInt(input.expectedRevision),
  };
};
const prepare = (
  context: ConnectionStoreContext,
  request: ConnectionMutationRequest,
): Prepared => {
  switch (request.method) {
    case "connection.capacity.set":
      return prepareCapacityChange(context, request.parameters);
    case "connection.create":
      return prepareCreation(context, request.parameters);
    case "connection.state.set":
      return prepareStateChange(context, request.parameters);
  }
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
    maxConcurrentSessions: prepared.connection.maxConcurrentSessions,
    state: prepared.connection.state,
  }),
  eventType: prepared.eventType,
  expectedRevision: prepared.expectedRevision,
  resultJson: JSON.stringify(prepared.connection),
  targetId: prepared.connection.connectionId,
  targetType: CONNECTION_AGGREGATE_TYPE,
});

type MutationCommon = {
  readonly commandId: string;
  readonly connection: Connection;
  readonly delivery: "duplicate" | "new";
  readonly receipt: ReturnType<typeof commandReceiptFromPersisted>;
};
const mutationResult = (
  request: ConnectionMutationRequest,
  common: MutationCommon,
) => {
  switch (request.method) {
    case "connection.capacity.set":
      return connectionCapacitySetResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
        method: request.method,
      });
    case "connection.create":
      return connectionCreateResultSchema.parse({
        ...common,
        method: request.method,
      });
    case "connection.state.set":
      return connectionStateSetResultSchema.parse({
        ...common,
        expectedRevision: request.parameters.expectedRevision,
        method: request.method,
      });
  }
};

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
  return mutationResult(request, {
    commandId,
    connection: connectionSchema.parse(JSON.parse(persisted.resultJson)),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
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
  const prepared = prepare(context, request);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: journalInput(identity, prepared),
    mutate: prepared.apply,
    recordedAt: context.now,
  });
  return resultFromCommand(request, identity.commandId, persisted);
};
