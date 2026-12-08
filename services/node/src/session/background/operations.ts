import type { DatabaseSync } from "node:sqlite";

import type { SessionBackgroundJob } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";
import type { PreviewProofs } from "../preview-proof/index.js";

import {
  admitBackgroundCancel,
  type CancelConfirmParameters,
  type CancelConfirmResult,
  type CancelPreviewParameters,
  type CancelPreviewResult,
  clearBackgroundMarks,
  keepBackgroundMarks,
  markBackgroundJob,
  type MarkParameters,
  type MarkResult,
  previewBackgroundCancel,
  readBackgroundMarks,
  recordBackgroundCancel,
} from "./storage.js";

/** The durable side of a Session's background jobs: its marks and the receipts of a mark or a stop. */
export type SessionBackgroundDatabaseOperations = {
  /** The first answer of a stop already confirmed, undefined for a new one that repeats a live preview; refuses anything else. */
  readonly admitBackgroundCancel: (
    actorId: string,
    parameters: CancelConfirmParameters,
  ) => Effect.Effect<CancelConfirmResult | undefined, NodeRuntimeError>;
  /** Drops every mark at the Node's start, when no harness runs yet. */
  readonly clearBackgroundMarksAtStart: Effect.Effect<void, NodeRuntimeError>;
  /** Drops the Session's marks on every job but `jobIds`. */
  readonly keepBackgroundMarks: (
    sessionId: string,
    jobIds: readonly string[],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Marks one job the caller found running; a repeated command answers its first receipt. */
  readonly markBackgroundJob: (
    actorId: string,
    parameters: MarkParameters,
    running: boolean,
  ) => Effect.Effect<MarkResult, NodeRuntimeError>;
  readonly previewBackgroundCancel: (
    actorId: string,
    parameters: CancelPreviewParameters,
    job: SessionBackgroundJob,
  ) => Effect.Effect<CancelPreviewResult, NodeRuntimeError>;
  /** The jobs a Session marked; fails for an unknown Session. */
  readonly readBackgroundMarks: (
    sessionId: string,
  ) => Effect.Effect<ReadonlySet<string>, NodeRuntimeError>;
  readonly recordBackgroundCancel: (
    actorId: string,
    parameters: CancelConfirmParameters,
  ) => Effect.Effect<CancelConfirmResult, NodeRuntimeError>;
};

const requireSession = (database: DatabaseSync, sessionId: string): void => {
  if (
    database
      .prepare("SELECT 1 AS found FROM sessions WHERE session_id = ?")
      .get(sessionId) === undefined
  )
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session does not exist.",
    );
};

type Storage = {
  readonly database: DatabaseSync;
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
};

/** The marks a Session holds: read, set and dropped. */
const markOperations = ({ database, semaphore }: Storage) => ({
  clearBackgroundMarksAtStart: wrapStoreWrite(semaphore, Effect.void, (now) => {
    clearBackgroundMarks(database, now);
  }),
  keepBackgroundMarks: (sessionId: string, jobIds: readonly string[]) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      keepBackgroundMarks({ database, now }, sessionId, jobIds);
    }),
  markBackgroundJob: (
    actorId: string,
    parameters: MarkParameters,
    running: boolean,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      markBackgroundJob({ actorId, database, now }, parameters, running),
    ),
  readBackgroundMarks: (sessionId: string) =>
    wrapStoreRead(() => {
      requireSession(database, sessionId);
      return readBackgroundMarks(database, sessionId);
    }),
});

/** A stop's preview, its admission and its receipt. */
const cancelOperations = ({ database, previewProofs, semaphore }: Storage) => ({
  admitBackgroundCancel: (
    actorId: string,
    parameters: CancelConfirmParameters,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      admitBackgroundCancel(
        { actorId, database, now, previewProofs },
        parameters,
      ),
    ),
  previewBackgroundCancel: (
    actorId: string,
    parameters: CancelPreviewParameters,
    job: SessionBackgroundJob,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      previewBackgroundCancel({ actorId, now, previewProofs }, parameters, job),
    ),
  recordBackgroundCancel: (
    actorId: string,
    parameters: CancelConfirmParameters,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      recordBackgroundCancel({ actorId, database, now }, parameters),
    ),
});

/** Background-job storage over the Node's one connection, sharing its one set of preview proofs. */
export const makeSessionBackgroundDatabaseOperations = (
  storage: Storage,
): SessionBackgroundDatabaseOperations => ({
  ...markOperations(storage),
  ...cancelOperations(storage),
});
