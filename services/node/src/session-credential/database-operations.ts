import type { DatabaseSync } from "node:sqlite";

import type { SessionRole } from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import {
  issueSessionCredential,
  resolveSessionCredential,
  revokeAllSessionCredentials,
  revokeSessionCredential,
  type SessionCredentialIssue,
  type SessionPrincipal,
} from "./store.js";

export type SessionCredentialDatabaseOperations = {
  readonly issueSessionCredential: (
    issue: SessionCredentialIssue,
  ) => Effect.Effect<SessionRole, NodeRuntimeError>;
  readonly resolveSessionCredential: (
    credentialDigest: string,
  ) => Effect.Effect<SessionPrincipal, NodeRuntimeError>;
  readonly revokeAllSessionCredentials: Effect.Effect<number, NodeRuntimeError>;
  readonly revokeSessionCredential: (
    credentialId: string,
  ) => Effect.Effect<number, NodeRuntimeError>;
};

/** Credential writes share the Node's single writer with Session state. */
export const makeSessionCredentialDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionCredentialDatabaseOperations => ({
  issueSessionCredential: (issue) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      issueSessionCredential(database, issue, recordedAt),
    ),
  resolveSessionCredential: (credentialDigest) =>
    Effect.flatMap(DateTime.now, (now) =>
      wrapStoreRead(() =>
        resolveSessionCredential(
          database,
          credentialDigest,
          DateTime.formatIso(now),
        ),
      ),
    ),
  revokeAllSessionCredentials: wrapStoreWrite(
    semaphore,
    Effect.void,
    (recordedAt) => revokeAllSessionCredentials(database, recordedAt),
  ),
  revokeSessionCredential: (credentialId) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      revokeSessionCredential(database, credentialId, recordedAt),
    ),
});
