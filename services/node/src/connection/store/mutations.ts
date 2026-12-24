import { join } from "node:path";

import {
  type Connection,
  CONNECTION_SCHEMA_VERSION,
  type ConnectionCapacitySetParameters,
  connectionCapacitySetResultSchema,
  type ConnectionCreateParameters,
  connectionCreateResultSchema,
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateResultSchema,
  type ConnectionLoginCompleteParameters,
  connectionLoginCompleteResultSchema,
  type ConnectionLoginStartParameters,
  type ConnectionLoginStartResult,
  connectionLoginStartResultSchema,
  connectionSchema,
  type ConnectionStateSetParameters,
  connectionStateSetResultSchema,
  EXECUTOR_IDS,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { defaultAdmissionCaps } from "../../configuration/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  CONNECTION_AGGREGATE_TYPE,
  type ConnectionMutationRequest,
  type ConnectionStoreContext,
  nullValue,
} from "../records/index.js";
import { requireStoredConnection } from "../records/index.js";

import { connectionCommandIdentity } from "./identity.js";

/** A small default keeps subscription accounts within ordinary usage. */
export const DEFAULT_CONNECTION_SESSIONS =
  defaultAdmissionCaps.defaultAccountSessions;

export type ConnectionLogin = ConnectionLoginStartResult["login"];

type Prepared = {
  readonly apply: () => void;
  readonly connection: Connection;
  readonly eventType: string;
  readonly expectedRevision: bigint;
  readonly login?: ConnectionLogin;
};

const requireUniqueCreation = (
  context: ConnectionStoreContext,
  input: Pick<
    ConnectionCreateParameters,
    "configRootKind" | "executor" | "name"
  >,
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

/** A system-default account reaching its endpoint through the CLI's own config keeps the host alone. */
const endpointOf = (host: string | undefined) =>
  host === undefined ? {} : { endpoint: { credential: "cli-config", host } };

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
    ...endpointOf(input.endpointHost),
    executor: input.executor,
    limitedUntil: nullValue,
    maxConcurrentSessions:
      input.maxConcurrentSessions ??
      context.defaultAccountSessions ??
      DEFAULT_CONNECTION_SESSIONS,
    name: input.name,
    revision: "1",
    schemaVersion: CONNECTION_SCHEMA_VERSION,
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
      `INSERT INTO connections(connection_id, name, executor, config_root_kind, config_root_path, endpoint_host, state, max_concurrent_sessions, limited_until, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`,
    )
    .run(
      connection.connectionId,
      connection.name,
      connection.executor,
      connection.configRoot.kind,
      connection.configRoot.kind === "maia-managed"
        ? connection.configRoot.path
        : nullValue,
      connection.endpoint?.host ?? nullValue,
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

/** A gateway row: placeholder executor, Maia-managed root for its key (v45). */
const insertGateway = (
  context: ConnectionStoreContext,
  connection: Connection,
): void => {
  const baseUrl = connection.gateway?.baseUrl;
  if (baseUrl === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "A gateway record needs its base URL.",
    );
  insertConnection(context, { ...connection, executor: EXECUTOR_IDS.codex });
  context.database
    .prepare(
      `INSERT INTO connection_gateways(connection_id, base_url, key_env, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      connection.connectionId,
      baseUrl,
      connection.gateway?.keyEnv ?? nullValue,
      connection.createdAt,
    );
};
const gatewayRecord = (
  context: ConnectionStoreContext,
  input: ConnectionGatewayCreateParameters,
): Connection => {
  const connectionId = context.newConnectionId();
  return connectionSchema.parse({
    configRoot: {
      kind: "maia-managed",
      path: join(context.accountsDirectory, connectionId),
    },
    connectionId,
    createdAt: context.now,
    executor: "gateway",
    gateway: {
      baseUrl: input.baseUrl,
      ...(input.apiKeyEnv === undefined ? {} : { keyEnv: input.apiKeyEnv }),
    },
    limitedUntil: nullValue,
    maxConcurrentSessions:
      input.maxConcurrentSessions ??
      context.defaultAccountSessions ??
      DEFAULT_CONNECTION_SESSIONS,
    name: input.name,
    revision: "1",
    schemaVersion: CONNECTION_SCHEMA_VERSION,
    state: "enabled",
    updatedAt: context.now,
  });
};
/** Gateway names share the Maia-managed placeholder row's uniqueness. */
const gatewayUniqueness = (name: string) =>
  ({
    configRootKind: "maia-managed",
    executor: EXECUTOR_IDS.codex,
    name,
  }) as const;
const prepareGatewayCreation = (
  context: ConnectionStoreContext,
  input: ConnectionGatewayCreateParameters,
): Prepared => {
  const unique = gatewayUniqueness(input.name);
  requireUniqueCreation(context, unique);
  const connection = gatewayRecord(context, input);
  return {
    apply: () => {
      requireUniqueCreation(context, unique);
      insertGateway(context, connection);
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

type UpdatedColumn = "max_concurrent_sessions" | "state";
/** Compare-and-set on the revision before `next`: a concurrent change updates no row and fails. */
const updateColumn = (
  context: ConnectionStoreContext,
  column: UpdatedColumn,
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
/** A sign-in started; the vendor finishes it inside the account root. */
const bumpRevision = (context: ConnectionStoreContext, next: Connection) => {
  const changed = context.database
    .prepare(
      `UPDATE connections SET revision = revision + 1, updated_at = ?
       WHERE connection_id = ? AND revision = ?`,
    )
    .run(next.updatedAt, next.connectionId, Number(next.revision) - 1);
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
const prepareLoginStart = (
  context: ConnectionStoreContext,
  input: ConnectionLoginStartParameters,
  login: ConnectionLogin | undefined,
): Prepared => {
  if (login === undefined)
    throw makeNodeRuntimeError(
      "command_not_implemented",
      "The vendor sign-in must be started before it is recorded.",
    );
  const next = revisedRecord(context, input, {});
  return {
    apply: () => {
      bumpRevision(context, next);
    },
    connection: next,
    eventType: "connection.login.started",
    expectedRevision: BigInt(input.expectedRevision),
    login,
  };
};
/** The vendor CLI reported the account signed in; the journal keeps the record alone, never the code. */
const prepareLoginComplete = (
  context: ConnectionStoreContext,
  input: ConnectionLoginCompleteParameters,
): Prepared => {
  const next = revisedRecord(context, input, {});
  return {
    apply: () => {
      bumpRevision(context, next);
    },
    connection: next,
    eventType: "connection.login.completed",
    expectedRevision: BigInt(input.expectedRevision),
  };
};
const prepare = (
  context: ConnectionStoreContext,
  request: ConnectionMutationRequest,
  login: ConnectionLogin | undefined,
): Prepared => {
  switch (request.method) {
    case "connection.capacity.set":
      return prepareCapacityChange(context, request.parameters);
    case "connection.create":
      return prepareCreation(context, request.parameters);
    case "connection.gateway.create":
      return prepareGatewayCreation(context, request.parameters);
    case "connection.login.complete":
      return prepareLoginComplete(context, request.parameters);
    case "connection.login.start":
      return prepareLoginStart(context, request.parameters, login);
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
  resultJson: JSON.stringify(
    prepared.login === undefined
      ? { connection: prepared.connection }
      : { connection: prepared.connection, login: prepared.login },
  ),
  targetId: prepared.connection.connectionId,
  targetType: CONNECTION_AGGREGATE_TYPE,
});

/** v42 journals `{ connection, login? }`; earlier results hold the bare record. */
const storedResult = (
  resultJson: string,
): { readonly connection: Connection; readonly login?: unknown } => {
  const parsed: unknown = JSON.parse(resultJson);
  const hasConnection =
    typeof parsed === "object" && parsed !== null && "connection" in parsed;
  const login =
    hasConnection && "login" in parsed ? { login: parsed.login } : {};
  return {
    connection: connectionSchema.parse(
      hasConnection ? parsed.connection : parsed,
    ),
    ...login,
  };
};

type MutationCommon = {
  readonly commandId: string;
  readonly connection: Connection;
  readonly delivery: "duplicate" | "new";
  readonly login?: unknown;
  readonly receipt: ReturnType<typeof commandReceiptFromPersisted>;
};
const revisionedResult = (
  request: Exclude<
    ConnectionMutationRequest,
    { readonly method: "connection.create" | "connection.gateway.create" }
  >,
  common: MutationCommon,
) => {
  const value = {
    ...common,
    expectedRevision: request.parameters.expectedRevision,
    method: request.method,
  };
  switch (request.method) {
    case "connection.capacity.set":
      return connectionCapacitySetResultSchema.parse(value);
    case "connection.login.complete":
      return connectionLoginCompleteResultSchema.parse(value);
    case "connection.login.start":
      return connectionLoginStartResultSchema.parse(value);
    case "connection.state.set":
      return connectionStateSetResultSchema.parse(value);
  }
};
const mutationResult = (
  request: ConnectionMutationRequest,
  common: MutationCommon,
) => {
  if (request.method === "connection.create")
    return connectionCreateResultSchema.parse({
      ...common,
      method: request.method,
    });
  // The store never sees the key; the application replaces `keyCustody` with
  // what the key store did before the result leaves the Node.
  return request.method === "connection.gateway.create"
    ? connectionGatewayCreateResultSchema.parse({
        ...common,
        keyCustody: "stored",
        method: request.method,
      })
    : revisionedResult(request, common);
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
    ...storedResult(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });
};

/** The journaled answer to a command id already used, so a retry starts nothing new. */
export const replayConnectionMutation = (
  context: ConnectionStoreContext,
  request: ConnectionMutationRequest,
) => {
  const identity = connectionCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  return existing === undefined
    ? undefined
    : resultFromCommand(request, identity.commandId, existing);
};

export const mutateConnection = (
  context: ConnectionStoreContext,
  request: ConnectionMutationRequest,
  login?: ConnectionLogin,
) => {
  const identity = connectionCommandIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  if (existing !== undefined)
    return resultFromCommand(request, identity.commandId, existing);
  const prepared = prepare(context, request, login);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: journalInput(identity, prepared),
    mutate: prepared.apply,
    recordedAt: context.now,
  });
  return resultFromCommand(request, identity.commandId, persisted);
};
