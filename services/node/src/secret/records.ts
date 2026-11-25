import type { DatabaseSync } from "node:sqlite";

import {
  type SecretRequestParameters,
  type SecretRequestResult,
  secretRequestResultSchema,
  type SecretSetConfirmParameters,
  type SecretSetConfirmResult,
  secretSetConfirmResultSchema,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/index.js";

import {
  commitSecretRequest,
  commitSecretSet,
  findSecretSet,
  readSecretRevision,
  type SecretRequestCommit,
} from "./store.js";

/** The Session that asks, as its receipt names it. */
export type SecretAsker = {
  readonly actorId: string;
  readonly sessionId: string;
};

/**
 * The journal side of secrets: a request card for a name, and the record that
 * a person set a value. Every result and event carries a name and no value;
 * the value goes to the secret store and nowhere else.
 */
export type SecretRecords = {
  /** The receipt of an earlier confirmation with this command ID, if any. */
  readonly findSet: (
    actorId: string,
    parameters: SecretSetConfirmParameters,
  ) => Effect.Effect<SecretSetConfirmResult | undefined, NodeRuntimeError>;
  /** Records a set once the secret store holds the value. */
  readonly recordSet: (
    actorId: string,
    parameters: SecretSetConfirmParameters,
  ) => Effect.Effect<SecretSetConfirmResult, NodeRuntimeError>;
  /** Posts one card for a name a Session asks for. */
  readonly request: (
    asker: SecretAsker,
    parameters: SecretRequestParameters,
  ) => Effect.Effect<SecretRequestResult, NodeRuntimeError>;
  /** `0` while the name holds no value, `1` once it does. */
  readonly revision: (name: string) => Effect.Effect<string, NodeRuntimeError>;
};

export type SecretRecordsInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

const invalidResult = () =>
  makeNodeRuntimeError("internal_error", "The secret result is invalid.");

const confirmResult = (
  parameters: SecretSetConfirmParameters,
  persisted: PersistedCommandResult,
): SecretSetConfirmResult =>
  secretSetConfirmResultSchema.parse({
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    inputDigest: parameters.inputDigest,
    method: "secret.set.confirm",
    name: parameters.name,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  });

const requestResultOf = (
  parameters: SecretRequestParameters,
  { itemId, persisted }: SecretRequestCommit,
): SecretRequestResult =>
  secretRequestResultSchema.parse({
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    itemId,
    method: "secret.request",
    name: parameters.name,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  });

const secretReads = (
  database: DatabaseSync,
): Pick<SecretRecords, "findSet" | "revision"> => ({
  findSet: (actorId, parameters) =>
    wrapStoreRead(() => findSecretSet(database, actorId, parameters)).pipe(
      Effect.flatMap((persisted) =>
        persisted === undefined
          ? Effect.undefined
          : Effect.try({
              catch: invalidResult,
              try: () => confirmResult(parameters, persisted),
            }),
      ),
    ),
  revision: (name) => wrapStoreRead(() => readSecretRevision(database, name)),
});

const secretWrites = ({
  database,
  semaphore,
}: SecretRecordsInput): Pick<SecretRecords, "recordSet" | "request"> => ({
  recordSet: (actorId, parameters) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      commitSecretSet(database, { actorId, now, parameters }),
    ).pipe(
      Effect.flatMap((persisted) =>
        Effect.try({
          catch: invalidResult,
          try: () => confirmResult(parameters, persisted),
        }),
      ),
    ),
  request: ({ actorId, sessionId }, parameters) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      commitSecretRequest(database, { actorId, now, parameters, sessionId }),
    ).pipe(
      Effect.flatMap((commit) =>
        Effect.try({
          catch: invalidResult,
          try: () => requestResultOf(parameters, commit),
        }),
      ),
    ),
});

/** The secret journal over the Node database; writes serialize on the Node semaphore. */
export const makeSecretRecords = (
  input: SecretRecordsInput,
): SecretRecords => ({
  ...secretReads(input.database),
  ...secretWrites(input),
});
