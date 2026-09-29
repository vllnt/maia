import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { Connection } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";
import { wrapStoreWrite } from "../storage/store-effect.js";

import type { ConnectionRequest, ConnectionResult } from "./contract.js";
import { type ConnectionLimitInput, recordConnectionLimit } from "./limit.js";
import { requireStoredConnection } from "./records.js";
import { executeConnectionStoreRequest } from "./store.js";

export type ConnectionDatabaseOperations = {
  readonly executeConnectionRequest: (
    actorId: string,
    request: ConnectionRequest,
  ) => Effect.Effect<ConnectionResult, NodeRuntimeError>;
  readonly readConnection: (
    connectionId: string,
  ) => Effect.Effect<Connection, NodeRuntimeError>;
  readonly recordConnectionLimit: (
    input: ConnectionLimitInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type ConnectionDatabaseInput = {
  /** Node-private parent of every Maia-managed account config root. */
  readonly accountsDirectory: string;
  readonly database: DatabaseSync;
  readonly makeId?: () => string;
  readonly semaphore: Semaphore.Semaphore;
};

const newConnectionId = () => `connection_${randomUUID().replaceAll("-", "")}`;

export const makeConnectionDatabaseOperations = ({
  accountsDirectory,
  database,
  makeId = newConnectionId,
  semaphore,
}: ConnectionDatabaseInput): ConnectionDatabaseOperations => ({
  executeConnectionRequest: (actorId, request) =>
    // The shared wrapper serializes reads with writes and supplies the Effect clock.
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeConnectionStoreRequest(
        { accountsDirectory, actorId, database, newConnectionId: makeId, now },
        request,
      ),
    ),
  readConnection: (connectionId) =>
    wrapStoreWrite(
      semaphore,
      Effect.void,
      () => requireStoredConnection(database, connectionId).connection,
    ),
  recordConnectionLimit: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      recordConnectionLimit({ database, now }, input);
    }),
});
