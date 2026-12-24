import {
  type Connection,
  connectionCapacitySetResultSchema,
  connectionCreateResultSchema,
  connectionGatewayCreateResultSchema,
  connectionLoginCompleteResultSchema,
  connectionLoginStartResultSchema,
  connectionSchema,
  connectionStateSetResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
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
} from "../records/index.js";

import { connectionCommandIdentity } from "./identity.js";
import { type ConnectionLogin, prepare, type Prepared } from "./prepare.js";

export {
  type ConnectionLogin,
  DEFAULT_CONNECTION_SESSIONS,
} from "./prepare.js";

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
