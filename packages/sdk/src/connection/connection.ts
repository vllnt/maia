import {
  type ConnectionCapacitySetParameters,
  type ConnectionCapacitySetResult,
  connectionCapacitySetResultSchema,
  type ConnectionCreateParameters,
  type ConnectionCreateResult,
  connectionCreateResultSchema,
  type ConnectionListParameters,
  type ConnectionListResult,
  connectionListResultSchema,
  type ConnectionShowParameters,
  type ConnectionShowResult,
  connectionShowResultSchema,
  type ConnectionStateSetParameters,
  type ConnectionStateSetResult,
  connectionStateSetResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError, verifiedMutation } from "../request/index.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The connection response did not match the request.",
    );
};
const parseCreate = (value: unknown, input: ConnectionCreateParameters) => {
  const result = connectionCreateResultSchema.parse(value);
  const record = result.connection;
  requireMatch(
    result.commandId === input.commandId &&
      record.name === input.name &&
      record.executor === input.executor &&
      record.configRoot.kind === input.configRootKind &&
      (input.maxConcurrentSessions === undefined ||
        record.maxConcurrentSessions === input.maxConcurrentSessions),
  );
  return result;
};
const parseList = (value: unknown, input: ConnectionListParameters) => {
  const result = connectionListResultSchema.parse(value);
  requireMatch(
    result.items.length <= input.limit &&
      (result.nextCursor === undefined ||
        result.nextCursor !== input.afterCursor),
  );
  return result;
};
const parseShow = (value: unknown, input: ConnectionShowParameters) => {
  const result = connectionShowResultSchema.parse(value);
  requireMatch(result.connection.connectionId === input.connectionId);
  return result;
};
const parseStateSet = (value: unknown, input: ConnectionStateSetParameters) => {
  const result = connectionStateSetResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.connection.connectionId === input.connectionId &&
      result.expectedRevision === input.expectedRevision &&
      result.connection.state === input.state,
  );
  return result;
};

const parseCapacitySet = (
  value: unknown,
  input: ConnectionCapacitySetParameters,
) => {
  const result = connectionCapacitySetResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.connection.connectionId === input.connectionId &&
      result.expectedRevision === input.expectedRevision &&
      result.connection.maxConcurrentSessions === input.maxConcurrentSessions,
  );
  return result;
};

export type ConnectionClient = {
  readonly createConnection: (
    parameters: ConnectionCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionCreateResult>;
  readonly listConnections: (
    parameters: ConnectionListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionListResult>;
  readonly setConnectionCapacity: (
    parameters: ConnectionCapacitySetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionCapacitySetResult>;
  readonly setConnectionState: (
    parameters: ConnectionStateSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionStateSetResult>;
  readonly showConnection: (
    parameters: ConnectionShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionShowResult>;
};
const makeConnectionReads = (
  request: LocalNodeRequester,
): Pick<ConnectionClient, "listConnections" | "showConnection"> => ({
  listConnections: (parameters, options) =>
    request(
      { method: "connection.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showConnection: (parameters, options) =>
    request(
      { method: "connection.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
const makeConnectionMutations = (
  request: LocalNodeRequester,
): Omit<ConnectionClient, "listConnections" | "showConnection"> => ({
  createConnection: (parameters, options) =>
    request(
      { method: "connection.create", parameters },
      { parse: (value) => parseCreate(value, parameters) },
      options,
    ),
  setConnectionCapacity: (parameters, options) =>
    request(
      { method: "connection.capacity.set", parameters },
      { parse: (value) => parseCapacitySet(value, parameters) },
      options,
    ),
  setConnectionState: (parameters, options) =>
    request(
      { method: "connection.state.set", parameters },
      { parse: (value) => parseStateSet(value, parameters) },
      options,
    ),
});
export const makeConnectionClient = (
  request: LocalNodeRequester,
): ConnectionClient => ({
  ...makeConnectionReads(request),
  ...makeConnectionMutations((payload, output, options) =>
    verifiedMutation(() => request(payload, output, options), options),
  ),
});

export {
  type Connection,
  type ConnectionCapacitySetParameters,
  connectionCapacitySetParametersSchema,
  type ConnectionCapacitySetResult,
  connectionCapacitySetResultSchema,
  type ConnectionCreateParameters,
  connectionCreateParametersSchema,
  type ConnectionCreateResult,
  connectionCreateResultSchema,
  type ConnectionExecutor,
  connectionExecutorSchema,
  type ConnectionListParameters,
  connectionListParametersSchema,
  type ConnectionListResult,
  connectionListResultSchema,
  connectionSchema,
  type ConnectionShowParameters,
  connectionShowParametersSchema,
  type ConnectionShowResult,
  connectionShowResultSchema,
  type ConnectionStateSetParameters,
  connectionStateSetParametersSchema,
  type ConnectionStateSetResult,
  connectionStateSetResultSchema,
  MAX_CONNECTION_PAGE_SIZE,
  MAX_CONNECTION_SESSIONS,
} from "@maiaos/protocol";
