import type { DatabaseSync } from "node:sqlite";

import {
  type SessionPinParameters,
  type SessionPinResult,
  sessionPinResultSchema,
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

type EditInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

export type SessionRenameInput = EditInput<SessionRenameParameters>;
export type SessionPinInput = EditInput<SessionPinParameters>;

/**
 * One edit a person makes to a Session's row (its title, its pin): the
 * column it sets, the value it binds, and how the journal names it.
 */
type Edit<TResult> = {
  /** The Session after the edit, before its revision and time move. */
  readonly change: (current: StoredSession) => StoredSession;
  readonly column: "pinned_at = NULLIF(?, '')" | "title = ?";
  readonly event: {
    readonly data: Readonly<Record<string, unknown>>;
    readonly type: "session.pinned" | "session.renamed";
  };
  readonly method: "session.pin" | "session.rename";
  /** The edit's name in an error: "rename" or "pin". */
  readonly noun: string;
  readonly parse: (value: unknown) => TResult;
  readonly value: (next: StoredSession) => string;
};

type Target = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** One edit's run: the database, the edit, the caller's input and the time. */
type Step<TResult> = {
  readonly database: DatabaseSync;
  readonly edit: Edit<TResult>;
  readonly input: EditInput<Target>;
  readonly recordedAt: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message, true);

/** Decodes a stored or replayed edit with its receipt. */
const resultFromCommand = <TResult>(
  edit: Edit<TResult>,
  commandId: string,
  result: PersistedCommandResult,
): TResult => {
  try {
    return edit.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: edit.method,
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(decodeJson(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `The persisted session ${edit.noun} result is invalid.`,
    );
  }
};

/** The same Session one revision later with the edit; its state and failure stay. */
const editedSession = <TResult>({
  database,
  edit,
  input: { parameters: target },
  recordedAt,
}: Step<TResult>): StoredSession => {
  const current = readSession(database, target.sessionId);
  if (current.revision !== target.expectedRevision)
    throw conflict(
      `The session revision changed before the ${edit.noun}: it is now ${current.revision}; retry at that revision with the same command id.`,
    );
  return {
    ...edit.change(current),
    revision: advanceSignedSqliteInteger(current.revision).toString(),
    updatedAt: recordedAt,
  };
};

/** Compare-and-set on the Session row; a missed row never gets a receipt. */
const updateRow = <TResult>(
  { database, edit, input: { parameters: target } }: Step<TResult>,
  next: StoredSession,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE sessions SET ${edit.column}, revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      edit.value(next),
      BigInt(next.revision),
      next.updatedAt,
      next.id,
      BigInt(target.expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw conflict(`The session changed before the ${edit.noun}.`);
};

const commitEdit = <TResult>(step: Step<TResult>): PersistedCommandResult => {
  const { database, edit, input, recordedAt } = step;
  const next = editedSession(step);
  updateRow(step, next);
  return commitCommandInCurrentTransaction(
    database,
    {
      actorId: input.actorId,
      aggregateId: next.id,
      aggregateType: SESSION_AGGREGATE_TYPE,
      commandId: input.parameters.commandId,
      eventPayloadJson: JSON.stringify({
        ...sessionRuntimeProfile(next),
        ...edit.event.data,
      }),
      eventType: edit.event.type,
      method: edit.method,
      requestDigest: input.requestDigest,
      resultJson: JSON.stringify(projectStoredSession(next)),
      targetId: next.id,
      targetType: SESSION_AGGREGATE_TYPE,
    },
    recordedAt,
  );
};

/** Runs an edit at the revision the caller read, or replays it under the same command ID. */
const editSession = <TResult>(step: Step<TResult>): TResult => {
  const { database, edit, input } = step;
  return resultFromCommand(
    edit,
    input.parameters.commandId,
    inTransaction(
      database,
      () =>
        findPersistedCommand(database, {
          actorId: input.actorId,
          commandId: input.parameters.commandId,
          method: edit.method,
          requestDigest: input.requestDigest,
        }) ?? commitEdit(step),
    ),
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
): SessionRenameResult => {
  const { title } = input.parameters;
  return editSession({
    database,
    edit: {
      change: (current) => ({ ...current, title }),
      column: "title = ?",
      event: { data: { title }, type: "session.renamed" },
      method: "session.rename",
      noun: "rename",
      parse: (value) => sessionRenameResultSchema.parse(value),
      value: () => title,
    },
    input,
    recordedAt,
  });
};

/**
 * Pins or unpins a Session at the revision the caller read, with a receipt
 * and a `session.pinned` event; a retry under the same command ID replays it.
 * A Session pinned again keeps the time of its first pin, so a repeated pin
 * never reorders it.
 */
export const pinSession = (
  database: DatabaseSync,
  input: SessionPinInput,
  recordedAt: string,
): SessionPinResult => {
  const { pinned } = input.parameters;
  return editSession({
    database,
    edit: {
      change: ({ pinnedAt, ...rest }) =>
        pinned ? { ...rest, pinnedAt: pinnedAt ?? recordedAt } : rest,
      column: "pinned_at = NULLIF(?, '')",
      event: { data: { pinned }, type: "session.pinned" },
      method: "session.pin",
      noun: "pin",
      parse: (value) => sessionPinResultSchema.parse(value),
      // An empty text stores NULL: the row holds no pin.
      value: (next) => next.pinnedAt ?? "",
    },
    input,
    recordedAt,
  });
};
