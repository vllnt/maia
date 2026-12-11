import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, Option, Schema, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";
import { CoordinationStore, StoreFailure } from "../store/index.js";

import type { InteractionRequest, InteractionResult } from "./contract.js";
import { executeInteractionStoreRequest } from "./store.js";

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
const secretSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const decodeSecret = Schema.decodeUnknownSync(secretSchema);
const decodeLegacyRow = Schema.decodeUnknownSync(
  Schema.Struct({ value: secretSchema }),
);

/** The secret an earlier Node kept beside the schema tag, if it made one. */
const readLegacySecret = (database: DatabaseSync): string | undefined => {
  const row = database
    .prepare("SELECT value FROM storage_metadata WHERE key = ?")
    .get(LEGACY_SECRET_KEY);
  return row === undefined ? undefined : decodeLegacyRow(row).value;
};

const attemptSecret = (read: () => string) =>
  Effect.try({
    catch: (cause) =>
      new StoreFailure({ cause, operation: "interaction.cursor-secret" }),
    try: read,
  });

/**
 * The secret that signs interaction list cursors. The first start writes it to
 * the coordination store once, from revision 0, carrying over the secret an
 * earlier Node kept in `storage_metadata` so its cursors stay valid; every
 * later start reads it back.
 */
export const ensureInteractionCursorSecret = (database: DatabaseSync) =>
  Effect.flatMap(Effect.service(CoordinationStore), (store) =>
    store.transaction((transaction) =>
      Effect.gen(function* () {
        const stored = yield* transaction.read(SECRET_RECORD);
        if (Option.isSome(stored))
          return yield* attemptSecret(() => decodeSecret(stored.value.value));
        const secret = yield* attemptSecret(
          () => readLegacySecret(database) ?? randomBytes(32).toString("hex"),
        );
        yield* transaction.compareAndSet({
          expectedRevision: 0n,
          key: SECRET_RECORD,
          value: secret,
        });
        return secret;
      }),
    ),
  );
