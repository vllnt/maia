import {
  type ConnectionCapacitySetParameters,
  connectionCapacitySetResultSchema,
  type ConnectionCreateParameters,
  connectionCreateResultSchema,
  connectionDetectResultSchema,
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateResultSchema,
  type ConnectionListParameters,
  connectionListResultSchema,
  type ConnectionLoginStartParameters,
  connectionLoginStartResultSchema,
  type ConnectionModelsListParameters,
  connectionModelsListResultSchema,
  type ConnectionShowParameters,
  connectionShowResultSchema,
  type ConnectionStateSetParameters,
  connectionStateSetResultSchema,
  type ConnectionSystemConfirmParameters,
  connectionSystemConfirmResultSchema,
  type ConnectionSystemPreviewParameters,
  connectionSystemPreviewResultSchema,
  type ConnectionUpkeepConfirmParameters,
  connectionUpkeepConfirmResultSchema,
  type ConnectionUpkeepPreviewParameters,
  connectionUpkeepPreviewResultSchema,
  connectionUpkeepRefreshResultSchema,
  type ConnectionUsageShowParameters,
  connectionUsageShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ConnectionClient } from "./connection.js";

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
/** The record the Node stored for this gateway; the key never comes back. */
const parseGatewayCreate = (
  value: unknown,
  input: ConnectionGatewayCreateParameters,
) => {
  const result = connectionGatewayCreateResultSchema.parse(value);
  const record = result.connection;
  requireMatch(
    result.commandId === input.commandId &&
      record.name === input.name &&
      record.gateway?.baseUrl === input.baseUrl &&
      (input.maxConcurrentSessions === undefined ||
        record.maxConcurrentSessions === input.maxConcurrentSessions),
  );
  return result;
};
const parseModelsList = (
  value: unknown,
  input: ConnectionModelsListParameters,
) => {
  const result = connectionModelsListResultSchema.parse(value);
  requireMatch(result.connectionId === input.connectionId);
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

const parseUsageShow = (
  value: unknown,
  input: ConnectionUsageShowParameters,
) => {
  const result = connectionUsageShowResultSchema.parse(value);
  requireMatch(result.connection.connectionId === input.connectionId);
  return result;
};
const revisedMatches = (
  result: {
    readonly commandId: string;
    readonly connection: { readonly connectionId: string };
    readonly expectedRevision: string;
  },
  input: {
    readonly commandId: string;
    readonly connectionId: string;
    readonly expectedRevision: string;
  },
): boolean =>
  result.commandId === input.commandId &&
  result.connection.connectionId === input.connectionId &&
  result.expectedRevision === input.expectedRevision;
const parseLoginStart = (
  value: unknown,
  input: ConnectionLoginStartParameters,
) => {
  const result = connectionLoginStartResultSchema.parse(value);
  requireMatch(
    revisedMatches(result, input) &&
      (input.flow === "browser") === (result.login.authUrl !== undefined),
  );
  return result;
};

const parseSystemPreview = (
  value: unknown,
  input: ConnectionSystemPreviewParameters,
) => {
  const result = connectionSystemPreviewResultSchema.parse(value);
  requireMatch(result.commandId === input.commandId);
  return result;
};
const parseSystemConfirm = (
  value: unknown,
  input: ConnectionSystemConfirmParameters,
) => {
  const result = connectionSystemConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest,
  );
  return result;
};

const parseUpkeepPreview = (
  value: unknown,
  input: ConnectionUpkeepPreviewParameters,
) => {
  const result = connectionUpkeepPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.executor === input.executor &&
      result.policy === input.policy,
  );
  return result;
};
const parseUpkeepConfirm = (
  value: unknown,
  input: ConnectionUpkeepConfirmParameters,
) => {
  const result = connectionUpkeepConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.executor === input.executor &&
      result.inputDigest === input.inputDigest &&
      result.policy === input.policy,
  );
  return result;
};

/** Keep the installed vendor CLIs current: ask the registry, then preview and confirm a policy. */
const makeUpkeepOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ConnectionClient, TError>,
  | "confirmConnectionUpkeep"
  | "previewConnectionUpkeep"
  | "refreshConnectionUpkeep"
> => ({
  confirmConnectionUpkeep: (parameters, options) =>
    mutate(
      { method: "connection.upkeep.confirm", parameters },
      { parse: (value) => parseUpkeepConfirm(value, parameters) },
      options,
    ),
  previewConnectionUpkeep: (parameters, options) =>
    read(
      { method: "connection.upkeep.preview", parameters },
      { parse: (value) => parseUpkeepPreview(value, parameters) },
      options,
    ),
  refreshConnectionUpkeep: (parameters, options) =>
    read(
      { method: "connection.upkeep.refresh", parameters },
      { parse: (value) => connectionUpkeepRefreshResultSchema.parse(value) },
      options,
    ),
});

/** Detect the installed vendor CLIs, then preview and confirm using them as they are. */
const makeSystemOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ConnectionClient, TError>,
  "confirmSystemConnections" | "detectConnections" | "previewSystemConnections"
> => ({
  confirmSystemConnections: (parameters, options) =>
    mutate(
      { method: "connection.system.confirm", parameters },
      { parse: (value) => parseSystemConfirm(value, parameters) },
      options,
    ),
  detectConnections: (parameters, options) =>
    read(
      { method: "connection.detect", parameters },
      { parse: (value) => connectionDetectResultSchema.parse(value) },
      options,
    ),
  previewSystemConnections: (parameters, options) =>
    read(
      { method: "connection.system.preview", parameters },
      { parse: (value) => parseSystemPreview(value, parameters) },
      options,
    ),
});

const makeConnectionReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ConnectionClient, TError>,
  "listConnections" | "showConnection" | "showConnectionUsage"
> => ({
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
  showConnectionUsage: (parameters, options) =>
    request(
      { method: "connection.usage.show", parameters },
      { parse: (value) => parseUsageShow(value, parameters) },
      options,
    ),
});
const makeConnectionRecordMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ConnectionClient, TError>,
  "createConnection" | "setConnectionCapacity" | "setConnectionState"
> => ({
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
const makeConnectionAccessMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<EffectClient<ConnectionClient, TError>, "startConnectionLogin"> => ({
  startConnectionLogin: (parameters, options) =>
    request(
      { method: "connection.login.start", parameters },
      { parse: (value) => parseLoginStart(value, parameters) },
      options,
    ),
});
/** Gateway Connections: store one with its key, then read its model list. */
const makeGatewayOperations = <TError>(
  read: LocalNodeEffectRequester<TError>,
  mutate: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ConnectionClient, TError>,
  "createGatewayConnection" | "listConnectionModels"
> => ({
  createGatewayConnection: (parameters, options) =>
    mutate(
      { method: "connection.gateway.create", parameters },
      { parse: (value) => parseGatewayCreate(value, parameters) },
      options,
    ),
  listConnectionModels: (parameters, options) =>
    read(
      { method: "connection.models.list", parameters },
      { parse: (value) => parseModelsList(value, parameters) },
      options,
    ),
});
export const makeConnectionOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ConnectionClient, MaiaClientError | TError> => {
  const verified: LocalNodeEffectRequester<MaiaClientError | TError> = (
    payload,
    output,
    options,
  ) => verifiedMutation(request(payload, output, options), options);
  return {
    ...makeConnectionReads(request),
    ...makeConnectionRecordMutations(verified),
    ...makeConnectionAccessMutations(verified),
    ...makeGatewayOperations<MaiaClientError | TError>(request, verified),
    ...makeSystemOperations<MaiaClientError | TError>(request, verified),
    ...makeUpkeepOperations<MaiaClientError | TError>(request, verified),
  };
};
