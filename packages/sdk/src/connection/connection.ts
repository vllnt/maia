import type {
  ConnectionCapacitySetParameters,
  ConnectionCapacitySetResult,
  ConnectionCreateParameters,
  ConnectionCreateResult,
  ConnectionListParameters,
  ConnectionListResult,
  ConnectionLoginStartParameters,
  ConnectionLoginStartResult,
  ConnectionShowParameters,
  ConnectionShowResult,
  ConnectionStateSetParameters,
  ConnectionStateSetResult,
  ConnectionUsageShowParameters,
  ConnectionUsageShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeConnectionOperations } from "./effect.js";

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
  readonly showConnectionUsage: (
    parameters: ConnectionUsageShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionUsageShowResult>;
  readonly startConnectionLogin: (
    parameters: ConnectionLoginStartParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ConnectionLoginStartResult>;
};
export const makeConnectionClient = (
  request: LocalNodeRequester,
): ConnectionClient =>
  toPromiseClient<ConnectionClient>(
    makeConnectionOperations(fromPromiseRequester(request)),
  );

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
  type ConnectionLoginStartParameters,
  connectionLoginStartParametersSchema,
  type ConnectionLoginStartResult,
  connectionLoginStartResultSchema,
  connectionSchema,
  type ConnectionShowParameters,
  connectionShowParametersSchema,
  type ConnectionShowResult,
  connectionShowResultSchema,
  type ConnectionStateSetParameters,
  connectionStateSetParametersSchema,
  type ConnectionStateSetResult,
  connectionStateSetResultSchema,
  type ConnectionUsage,
  connectionUsageSchema,
  type ConnectionUsageShowParameters,
  connectionUsageShowParametersSchema,
  type ConnectionUsageShowResult,
  connectionUsageShowResultSchema,
  MAX_CONNECTION_PAGE_SIZE,
  MAX_CONNECTION_SESSIONS,
  MAX_CONNECTION_USAGE_WINDOWS,
} from "@maiaos/protocol";
