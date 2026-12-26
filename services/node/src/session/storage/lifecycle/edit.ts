import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "../projection/index.js";
import {
  inTransaction,
  readSession,
  refuseHeldSwitchFence,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../record/index.js";

import type { LifecycleDatabase } from "./persisted.js";

export type EditInput<TParameters> = {
  readonly actorId: string;
  readonly parameters: TParameters;
  readonly requestDigest: string;
};

/**
 * One edit a person makes to a Session's row (its title, its pin, the model
 * and effort of its next turn): the columns it sets, the values it binds, and
 * how the journal names it.
 */
export type Edit<TResult> = {
  /** The Session after the edit, before its revision and time move. */
  readonly change: (current: StoredSession) => StoredSession;
  readonly column:
    | "executor_model = NULLIF(?, ''), executor_effort = NULLIF(?, ''), executor_effort_default = ?"
    | "pinned_at = NULLIF(?, '')"
    | "title = ?"
    | "tool_selection_revision = ?";
  readonly event: {
    readonly data: Readonly<Record<string, unknown>>;
    readonly type:
      | "session.pinned"
      | "session.renamed"
      | "session.settings.changed"
      | "session.tools.changed";
  };
  readonly method:
    | "session.pin"
    | "session.rename"
    | "session.settings.set"
    | "session.tools.set.confirm";
  /** The edit's name in an error: "rename" or "pin". */
  readonly noun: string;
  readonly parse: (value: unknown) => TResult;
  readonly values: (next: StoredSession) => readonly (number | string)[];
  readonly writeRelated?: (
    database: LifecycleDatabase,
    next: StoredSession,
  ) => void;
};

type Target = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** One edit's run: the database, the edit, the caller's input and the time. */
type Step<TResult> = {
  readonly database: LifecycleDatabase;
  readonly edit: Edit<TResult>;
  readonly input: EditInput<Target>;
  readonly recordedAt: string;
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

export const conflict = (message: string) =>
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
  refuseHeldSwitchFence(database, current.id);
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
      ...edit.values(next),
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
  edit.writeRelated?.(database, next);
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
export const editSession = <TResult>(step: Step<TResult>): TResult => {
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
