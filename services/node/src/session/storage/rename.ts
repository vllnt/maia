import type { DatabaseSync } from "node:sqlite";

import {
  type SessionRenameParameters,
  type SessionRenameResult,
  sessionRenameResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "./projection/index.js";
import {
  inTransaction,
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "./record/index.js";

export type SessionRenameInput = {
  readonly actorId: string;
  readonly parameters: SessionRenameParameters;
  readonly requestDigest: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

/** Decodes a stored or replayed rename with its receipt. */
const renameResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionRenameResult => {
  try {
    return sessionRenameResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.rename",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(decodeJson(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session rename result is invalid.",
    );
  }
};

/** The same Session one revision later with its new title; its state and failure stay. */
const renamedSession = (
  input: SessionRenameInput,
  recordedAt: string,
  database: DatabaseSync,
): StoredSession => {
  const current = readSession(database, input.parameters.sessionId);
  if (current.revision !== input.parameters.expectedRevision)
    throw conflict(
      `The session revision changed before the rename: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  return {
    ...current,
    revision: advanceSignedSqliteInteger(current.revision).toString(),
    title: input.parameters.title,
    updatedAt: recordedAt,
  };
};

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
const updateTitle = (
  database: DatabaseSync,
  input: SessionRenameInput,
  next: StoredSession,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET title = ?, revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      input.parameters.title,
      BigInt(next.revision),
      next.updatedAt,
      next.id,
      BigInt(input.parameters.expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict("The session changed before the rename.");
};

const commitRename = (
  database: DatabaseSync,
  input: SessionRenameInput,
  recordedAt: string,
): PersistedCommandResult => {
  const next = renamedSession(input, recordedAt, database);
  updateTitle(database, input, next);
  return commitCommandInCurrentTransaction(
    database,
    {
      actorId: input.actorId,
      aggregateId: next.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.parameters.commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(next),
        title: input.parameters.title,
      }),
      eventType: "session.renamed",
      method: "session.rename",
      requestDigest: input.requestDigest,
      resultJson: JSON.stringify(projectStoredSession(next)),
      targetId: next.id,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    recordedAt,
  );
};

/**
 * Renames a Session at the revision the caller read, with a receipt and a
 * `session.renamed` event; a retry under the same command ID replays it.
 */
export const renameSession = (
  database: DatabaseSync,
  input: SessionRenameInput,
  recordedAt: string,
): SessionRenameResult =>
  renameResultFromCommand(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: "session.rename",
          requestDigest: input.requestDigest,
        }) ?? commitRename(database, input, recordedAt),
    ),
  );
