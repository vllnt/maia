import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type {
  Connection,
  ConnectionExecutor,
  ConnectionLoginStartResult,
  ConnectionUpkeepConfirmParameters,
  ConnectionUsage,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import { defaultAdmissionCaps } from "../configuration/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type { UpdatePolicyState } from "../runtime/process/resource/integration-authorization/index.js";
import {
  type PersistedCommandResult,
  wrapStoreWrite,
} from "../storage/journal/index.js";

import {
  commitChange,
  type HarnessChangeStore,
  replayChange,
} from "./install/index.js";
import { type ConnectionLimitInput, recordConnectionLimit } from "./limit.js";
import type { ConnectionRequest, ConnectionResult } from "./records/index.js";
import {
  listStoredExecutorConnections,
  readSystemSetupState,
  requireStoredConnection,
  type SystemSetupState,
} from "./records/index.js";
import { readRefusedModels } from "./refused-models/index.js";
import { replayConnectionMutation } from "./store/index.js";
import { executeConnectionStoreRequest } from "./store/index.js";
import {
  claimSetupPreview,
  commitUpkeep,
  type IssuedSetupPreview,
  issueSetupPreview,
  readUpkeepState,
  recordSetupResult,
  replayUpkeep,
  type SetupBinding,
  type SetupPreviewState,
} from "./system/index.js";
import { writeConnectionUsage } from "./usage-store.js";

type LoginRequest = Extract<
  ConnectionRequest,
  {
    readonly method: "connection.login.complete" | "connection.login.start";
  }
>;

export type ConnectionDatabaseOperations = {
  readonly defaultAccountSessions?: number;
  readonly executeConnectionRequest: (
    actorId: string,
    request: ConnectionRequest,
  ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
  /** Receipts of CLI installs and updates. */
  readonly harnessChange: HarnessChangeStore;
  /** Every vendor account of one executor, oldest first, with its usage snapshot; never a gateway. */
  readonly listExecutorConnections: (
    executor: string,
  ) => Effect.Effect<readonly Connection[], NodeRuntimeError>;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  /** The models this account's provider refused (`readRefusedModels`). */
  readonly readRefusedModels: (
    connectionId: string,
  ) => Effect.Effect<readonly string[], NodeRuntimeError>;
  readonly recordConnectionLimit: (
    input: ConnectionLimitInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * Journals a sign-in the vendor already started, with what the operator
   * must open, or one the vendor finished, without the code that finished it.
   */
  readonly recordConnectionLogin: (
    actorId: string,
    request: LoginRequest,
    login?: ConnectionLoginStartResult["login"],
  ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
  readonly recordConnectionUsage: (
    connectionId: string,
    usage: ConnectionUsage,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly replayConnectionLogin: (
    actorId: string,
    request: LoginRequest,
  ) => Effect.Effect<ConnectionResult | undefined, NodeRuntimeError>;
  /** `maia setup`: system-default records and the proofs that bind a confirmation. */
  readonly systemSetup: SystemSetupOperations;
  /** The update policy kept on an executor's active authorization. */
  readonly upkeep: UpkeepOperations;
};

export type UpkeepOperations = {
  /** Sets the policy and journals its receipt in one transaction. */
  readonly commit: (
    actorId: string,
    parameters: ConnectionUpkeepConfirmParameters,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** The receipt a command id already holds. */
  readonly replay: (
    actorId: string,
    parameters: ConnectionUpkeepConfirmParameters,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /** The active authorization's policy; none while the CLI is not approved. */
  readonly state: (
    executor: ConnectionExecutor,
  ) => Effect.Effect<undefined | UpdatePolicyState, NodeRuntimeError>;
};

export type SystemSetupOperations = {
  /** Claims a preview for one confirmation, or returns its confirmed result. */
  readonly claimPreview: (
    check: SetupBinding & { readonly proof: string },
  ) => Effect.Effect<SetupPreviewState, NodeRuntimeError>;
  readonly issuePreview: (
    binding: SetupBinding,
  ) => Effect.Effect<IssuedSetupPreview, NodeRuntimeError>;
  readonly recordResult: (
    proof: string,
    resultJson: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly state: (
    executor: ConnectionExecutor,
  ) => Effect.Effect<SystemSetupState, NodeRuntimeError>;
};

export type ConnectionDatabaseInput = {
  /** Node-private parent of every Maia-managed account config root. */
  readonly accountsDirectory: string;
  readonly database: DatabaseSync;
  readonly defaultAccountSessions?: number;
  readonly makeId?: () => string;
  readonly semaphore: Semaphore.Semaphore;
};

const newConnectionId = () => `connection_${randomUUID().replaceAll("-", "")}`;

/** The one place that names where a profile keeps its account roots. */
export const connectionAccountsDirectory = (stateDirectory: string): string =>
  join(stateDirectory, "accounts");

type StoreInput = Required<ConnectionDatabaseInput>;

const storeContext = (input: StoreInput, actorId: string, now: string) => ({
  accountsDirectory: input.accountsDirectory,
  actorId,
  database: input.database,
  defaultAccountSessions: input.defaultAccountSessions,
  newConnectionId: input.makeId,
  now,
});

/** Operator requests and their sign-in variants, serialized with every write. */
const requestOperations = (
  input: StoreInput,
): Pick<
  ConnectionDatabaseOperations,
  "executeConnectionRequest" | "recordConnectionLogin" | "replayConnectionLogin"
> => ({
  executeConnectionRequest: (actorId, request) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      executeConnectionStoreRequest(storeContext(input, actorId, now), request),
    ),
  recordConnectionLogin: (actorId, request, login) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      executeConnectionStoreRequest(
        storeContext(input, actorId, now),
        request,
        login,
      ),
    ),
  replayConnectionLogin: (actorId, request) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      replayConnectionMutation(storeContext(input, actorId, now), request),
    ),
});

/** Node's own reads of its accounts; none of them is an operator request. */
const readOperations = (
  input: StoreInput,
): Pick<
  ConnectionDatabaseOperations,
  "listExecutorConnections" | "readConnection" | "readRefusedModels"
> => ({
  listExecutorConnections: (executor) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      listStoredExecutorConnections(input.database, executor),
    ),
  readConnection: (connectionId) =>
    wrapStoreWrite(
      input.semaphore,
      Effect.void,
      () => requireStoredConnection(input.database, connectionId).connection,
    ),
  readRefusedModels: (connectionId) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      readRefusedModels(input.database, connectionId),
    ),
});

/** The vendor's reports Node records about an account. */
const observationOperations = (
  input: StoreInput,
): Pick<
  ConnectionDatabaseOperations,
  "recordConnectionLimit" | "recordConnectionUsage"
> => ({
  recordConnectionLimit: (limit) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) => {
      recordConnectionLimit({ database: input.database, now }, limit);
    }),
  recordConnectionUsage: (connectionId, usage) =>
    wrapStoreWrite(input.semaphore, Effect.void, () => {
      writeConnectionUsage(input.database, connectionId, usage);
    }),
});

const systemSetupOperations = (input: StoreInput): SystemSetupOperations => ({
  claimPreview: (check) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      claimSetupPreview(input.database, check, now),
    ),
  issuePreview: (binding) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      issueSetupPreview(input.database, binding, now),
    ),
  recordResult: (proof, resultJson) =>
    wrapStoreWrite(input.semaphore, Effect.void, () => {
      recordSetupResult(input.database, proof, resultJson);
    }),
  state: (executor) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      readSystemSetupState(input.database, executor),
    ),
});

const harnessChangeOperations = (input: StoreInput): HarnessChangeStore => ({
  commit: ({ actorId, kind, parameters, resultJson }) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      commitChange(input.database, {
        actorId,
        kind,
        parameters,
        recordedAt: now,
        resultJson,
      }),
    ),
  replay: (actorId, change) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      replayChange(input.database, actorId, change),
    ),
});

const upkeepOperations = (input: StoreInput): UpkeepOperations => ({
  commit: (actorId, parameters) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      commitUpkeep(input.database, { actorId, parameters, recordedAt: now }),
    ),
  replay: (actorId, parameters) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      replayUpkeep(input.database, actorId, parameters),
    ),
  state: (executor) =>
    wrapStoreWrite(input.semaphore, Effect.void, () =>
      readUpkeepState(input.database, executor),
    ),
});

export const makeConnectionDatabaseOperations = ({
  defaultAccountSessions = defaultAdmissionCaps.defaultAccountSessions,
  makeId = newConnectionId,
  ...rest
}: ConnectionDatabaseInput): ConnectionDatabaseOperations => {
  const input: StoreInput = { ...rest, defaultAccountSessions, makeId };
  return {
    defaultAccountSessions,
    ...requestOperations(input),
    ...readOperations(input),
    ...observationOperations(input),
    harnessChange: harnessChangeOperations(input),
    systemSetup: systemSetupOperations(input),
    upkeep: upkeepOperations(input),
  };
};
