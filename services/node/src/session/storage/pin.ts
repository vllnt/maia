import type { DatabaseSync } from "node:sqlite";

import {
  type SessionPinParameters,
  type SessionPinResult,
  sessionPinResultSchema,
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

export type SessionPinInput = {
  readonly actorId: string;
  readonly parameters: SessionPinParameters;
  readonly requestDigest: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

/** Decodes a stored or replayed pin with its receipt. */
const pinResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionPinResult => {
  try {
    return sessionPinResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.pin",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(decodeJson(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session pin result is invalid.",
    );
  }
};

/**
 * The same Session one revision later, pinned or not. A Session pinned
 * again keeps the time of its first pin, so a repeated pin never reorders it.
 */
const pinnedSession = (
  input: SessionPinInput,
  recordedAt: string,
  database: DatabaseSync,
): StoredSession => {
  const current = readSession(database, input.parameters.sessionId);
  if (current.revision !== input.parameters.expectedRevision)
    throw conflict(
      `The session revision changed before the pin: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  const { pinnedAt: _previous, ...rest } = current;
  const next = {
    ...rest,
    revision: advanceSignedSqliteInteger(current.revision).toString(),
    updatedAt: recordedAt,
  };
  const { pinnedAt } = current;
  return input.parameters.pinned
    ? { ...next, pinnedAt: pinnedAt ?? recordedAt }
    : next;
};

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
const updatePin = (
  database: DatabaseSync,
  input: SessionPinInput,
  next: StoredSession,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET pinned_at = NULLIF(?, ''), revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      // An empty text stores NULL: the row holds no pin.
      next.pinnedAt ?? "",
      BigInt(next.revision),
      next.updatedAt,
      next.id,
      BigInt(input.parameters.expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict("The session changed before the pin.");
};

const commitPin = (
  database: DatabaseSync,
  input: SessionPinInput,
  recordedAt: string,
): PersistedCommandResult => {
  const next = pinnedSession(input, recordedAt, database);
  updatePin(database, input, next);
  return commitCommandInCurrentTransaction(
    database,
    {
      actorId: input.actorId,
      aggregateId: next.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.parameters.commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(next),
        pinned: input.parameters.pinned,
      }),
      eventType: "session.pinned",
      method: "session.pin",
      requestDigest: input.requestDigest,
      resultJson: JSON.stringify(projectStoredSession(next)),
      targetId: next.id,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    recordedAt,
  );
};

/**
 * Pins or unpins a Session at the revision the caller read, with a receipt
 * and a `session.pinned` event; a retry under the same command ID replays it.
 */
export const pinSession = (
  database: DatabaseSync,
  input: SessionPinInput,
  recordedAt: string,
): SessionPinResult =>
  pinResultFromCommand(
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: "session.pin",
          requestDigest: input.requestDigest,
        }) ?? commitPin(database, input, recordedAt),
    ),
  );
