import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  type SecretRequestParameters,
  type SecretRequestResult,
  secretRequestResultSchema,
  type SecretSetConfirmParameters,
  type SecretSetConfirmResult,
  secretSetConfirmResultSchema,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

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
  commitSecretUse,
  findSecretSet,
  findSecretUse,
  readRequestScopes,
  readSecretAnswered,
  readSecretBinding,
  readSecretRevision,
  readSecretUser,
  readSetOfCommand,
  readUnfinishedSecretUses,
  readWorkspaceProject,
  type SecretBinding,
  type SecretRequestCommit,
  type SecretScope,
  type SecretSetCommand,
  type SecretUseCommand,
  type SecretUser,
  type SecretUseRecord,
  type SecretUseStart,
  startSecretUse,
  storedBinding,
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
  /** Whether the set of the name answered a card of this Session while the Session ran. */
  readonly answered: (
    name: string,
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /** Where a set secret may go; undefined while the name holds no value. */
  readonly binding: (
    name: string,
  ) => Effect.Effect<SecretBinding | undefined, NodeRuntimeError>;
  /** The receipt of an earlier confirmation with this command ID, if any. */
  readonly findSet: (
    actorId: string,
    parameters: SecretSetConfirmParameters,
  ) => Effect.Effect<SecretSetConfirmResult | undefined, NodeRuntimeError>;
  /** The receipt of an earlier use with this command ID and reference, if any. */
  readonly findUse: (
    command: SecretUseCommand,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /** Records a set once the secret store holds the value. */
  readonly recordSet: (
    actorId: string,
    parameters: SecretSetConfirmParameters,
  ) => Effect.Effect<SecretSetConfirmResult, NodeRuntimeError>;
  /** Records one request the Node sent with a secret, and clears its intent. */
  readonly recordUse: (
    command: SecretUseCommand,
    record: SecretUseRecord,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** Posts one card for a name a Session asks for. */
  readonly request: (
    asker: SecretAsker,
    parameters: SecretRequestParameters,
  ) => Effect.Effect<SecretRequestResult, NodeRuntimeError>;
  /** The scopes of the Sessions whose open cards ask for the name. */
  readonly requestScopes: (
    name: string,
  ) => Effect.Effect<readonly SecretScope[], NodeRuntimeError>;
  /** `0` while the name holds no value, `1` once it does. */
  readonly revision: (name: string) => Effect.Effect<string, NodeRuntimeError>;
  /** The binding the actor's set under the command stored; a command used otherwise is a conflict. */
  readonly setOfCommand: (
    command: SecretSetCommand,
  ) => Effect.Effect<SecretBinding | undefined, NodeRuntimeError>;
  /** Records each request a stopped Node left without an end as `unknown`, and counts them. */
  readonly settleUnfinishedUses: () => Effect.Effect<number, NodeRuntimeError>;
  /** Writes the intent of one request before it leaves. */
  readonly startUse: (
    command: SecretUseCommand,
    start: SecretUseStart,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** A Session's scope and host authority; undefined for an unknown Session. */
  readonly user: (
    sessionId: string,
  ) => Effect.Effect<SecretUser | undefined, NodeRuntimeError>;
  /** The Project of a Workspace; undefined for an unknown Workspace. */
  readonly workspaceProject: (
    workspaceId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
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
    ...storedBinding(parameters),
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
): Omit<
  SecretRecords,
  "recordSet" | "recordUse" | "request" | "settleUnfinishedUses" | "startUse"
> => ({
  answered: (name, sessionId) =>
    wrapStoreRead(() => readSecretAnswered(database, { name, sessionId })),
  binding: (name) => wrapStoreRead(() => readSecretBinding(database, name)),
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
  findUse: (command) => wrapStoreRead(() => findSecretUse(database, command)),
  requestScopes: (name) =>
    wrapStoreRead(() => readRequestScopes(database, name)),
  revision: (name) => wrapStoreRead(() => readSecretRevision(database, name)),
  setOfCommand: (command) =>
    wrapStoreRead(() => readSetOfCommand(database, command)),
  user: (sessionId) => wrapStoreRead(() => readSecretUser(database, sessionId)),
  workspaceProject: (workspaceId) =>
    wrapStoreRead(() => readWorkspaceProject(database, workspaceId)),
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

/** A command ID no Session can guess, for a use whose own ID another operation took. */
const fallbackCommandId = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return `secret.used:${yield* Effect.orDie(crypto.uuidV4())}`;
}).pipe(Effect.provide(NodeCrypto.layer));

const recordUseOf =
  ({ database, semaphore }: SecretRecordsInput): SecretRecords["recordUse"] =>
  (command, record) =>
    Effect.flatMap(fallbackCommandId, (fallback) =>
      wrapStoreWrite(semaphore, Effect.void, (now) =>
        commitSecretUse(database, {
          command,
          fallbackCommandId: fallback,
          now,
          record,
        }),
      ),
    );

/** Records each use alone: one that fails waits for the next start and stops no other. */
const settleEach = (
  database: DatabaseSync,
  recordUse: SecretRecords["recordUse"],
) =>
  wrapStoreRead(() => readUnfinishedSecretUses(database)).pipe(
    Effect.flatMap((uses) =>
      Effect.forEach(uses, ({ command, record }) =>
        recordUse(command, record).pipe(
          Effect.as(1),
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning("maia.secret.use_settle_failed", error.code),
              0,
            ),
          ),
        ),
      ),
    ),
    Effect.map((settled) => settled.reduce((sum, one) => sum + one, 0)),
  );

const useWrites = (
  input: SecretRecordsInput,
): Pick<SecretRecords, "recordUse" | "settleUnfinishedUses" | "startUse"> => {
  const recordUse = recordUseOf(input);
  return {
    recordUse,
    settleUnfinishedUses: () => settleEach(input.database, recordUse),
    startUse: (command, start) =>
      wrapStoreWrite(input.semaphore, Effect.void, (now) => {
        startSecretUse(input.database, { command, now, start });
      }),
  };
};

/** The secret journal over the Node database; writes serialize on the Node semaphore. */
export const makeSecretRecords = (
  input: SecretRecordsInput,
): SecretRecords => ({
  ...secretReads(input.database),
  ...secretWrites(input),
  ...useWrites(input),
});
