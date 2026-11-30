import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";

import {
  attachmentOf,
  detachSession,
  type DetachSessionInput,
  findClaimRefusal,
  readDetachableClaim,
  type SessionAttachment,
} from "./claim.js";

/** What the Node's services read and write of a Session's claim on its native session. */
export type ClaimDatabaseOperations = {
  readonly detachSession: (
    input: DetachSessionInput,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** Why the claim forbids launching this Session's runtime, if it does. */
  readonly findSessionClaimRefusal: (
    sessionId: string,
  ) => Effect.Effect<NodeRuntimeError | undefined, NodeRuntimeError>;
  readonly readDetachableClaim: (
    sessionId: string,
  ) => Effect.Effect<SessionAttachment, NodeRuntimeError>;
};

/** The claim's rows, written by the Node's single writer. */
export const makeClaimDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ClaimDatabaseOperations => ({
  detachSession: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      detachSession(database, input, recordedAt),
    ),
  findSessionClaimRefusal: (sessionId) =>
    wrapStoreRead(() => findClaimRefusal(database, sessionId)),
  readDetachableClaim: (sessionId) =>
    wrapStoreRead(() => attachmentOf(readDetachableClaim(database, sessionId))),
});
