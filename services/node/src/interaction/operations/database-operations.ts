import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { wrapStoreWrite } from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  CoordinationStore,
  StoreFailure,
  type StoreTransaction,
} from "../../store/index.js";
import type { InteractionRequest, InteractionResult } from "../base/index.js";
import { executeInteractionStoreRequest } from "../write/index.js";

export type InteractionDatabaseOperations = {
  readonly executeInteractionRequest: (
    actorId: string,
    request: InteractionRequest,
  ) => Effect.Effect<InteractionResult, NodeRuntimeError>;
};
const newInteractionId = () =>
  `interaction_${randomUUID().replaceAll("-", "")}`;
export const makeInteractionDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  {
    cursorSecret,
    makeId = newInteractionId,
  }: { readonly cursorSecret: string; readonly makeId?: () => string },
): InteractionDatabaseOperations => ({
  executeInteractionRequest: (actorId, request) =>
    // This existing wrapper supplies serialization and the Effect clock to reads
    // as well as writes; the read handlers themselves never mutate SQLite.
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeInteractionStoreRequest(
        { actorId, cursorSecret, database, newInteractionId: makeId, now },
        request,
      ),
    ),
});

const LEGACY_SECRET_KEY = "interaction_cursor_secret_v1";
const SECRET_RECORD = {
  key: "cursor-secret",
  namespace: "interaction",
} as const;
const SECRET_OPERATION = "interaction.cursor-secret";
const secretSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const decodeSecret = Schema.decodeUnknownSync(secretSchema);
const decodeLegacyRow = Schema.decodeUnknownSync(
  Schema.Struct({ value: secretSchema }),
);

const attemptSecret = <TValue>(read: () => TValue) =>
  Effect.try({
    catch: (cause) => new StoreFailure({ cause, operation: SECRET_OPERATION }),
    try: read,
  });

/**
 * Keeps the secret in `storage_metadata`, where every Node version reads it:
 * an existing value wins over `candidate`, and a malformed one fails. It
 * takes the Node's write lock, as every other write on the connection does.
 */
const keepMetadataSecret = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  candidate: string,
) =>
  semaphore.withPermit(
    attemptSecret(() =>
      inImmediateTransaction(database, () => {
        database
          .prepare(
            "INSERT INTO storage_metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
          )
          .run(LEGACY_SECRET_KEY, candidate);
        return decodeLegacyRow(
          database
            .prepare("SELECT value FROM storage_metadata WHERE key = ?")
            .get(LEGACY_SECRET_KEY),
        ).value;
      }),
    ),
  );

const newSecret = () => randomBytes(32).toString("hex");

/**
 * The secret on a database opened below the latest schema, which has no
 * coordination store: `storage_metadata` alone keeps it.
 */
export const keepMetadataCursorSecret = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => keepMetadataSecret(database, semaphore, newSecret());

/** Records `secret` from revision 0, or checks the store already holds it. */
const recordSecret = (transaction: StoreTransaction, secret: string) =>
  Effect.gen(function* () {
    const stored = yield* transaction.read(SECRET_RECORD);
    if (Option.isNone(stored))
      return yield* transaction.compareAndSet({
        expectedRevision: 0n,
        key: SECRET_RECORD,
        value: secret,
      });
    const value = yield* attemptSecret(() => decodeSecret(stored.value.value));
    if (value === secret) return stored.value;
    return yield* new StoreFailure({
      cause:
        "The coordination store and storage_metadata hold different interaction cursor secrets.",
      operation: SECRET_OPERATION,
    });
  });

/**
 * The secret that signs interaction list cursors. `storage_metadata` keeps it
 * first, carrying over the secret an earlier Node made, so a Node rolled back
 * to an earlier version reads the same secret and its cursors stay valid. The
 * coordination store then records it once, from revision 0. Two copies that
 * disagree fail closed.
 */
export const ensureInteractionCursorSecret = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.gen(function* () {
    const store = yield* CoordinationStore;
    const secret = yield* keepMetadataCursorSecret(database, semaphore);
    yield* store.transaction((transaction) =>
      recordSecret(transaction, secret),
    );
    return secret;
  });
