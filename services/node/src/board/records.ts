import type { DatabaseSync } from "node:sqlite";

import {
  type BoardMessage,
  type BoardTask,
  type BoardTaskActivity,
  boardTaskActivitySchema,
  MAX_BOARD_THREAD_MESSAGES,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  type ActivityEntry,
  activityRowSchema,
  cursorFields,
  cursorSequence,
  decodeBody,
  decodeJson,
  decodeLabels,
  decodeMessageRow,
  decodeTaskRow,
  type LedgerRunStates,
  MESSAGE_COLUMNS,
  REPLY_COUNT,
  TASK_SELECT,
  taskNotFound,
  type TaskRow,
} from "./records/index.js";
export {
  decodeTaskRows,
  EFFECTIVE_STATE,
  HELD,
  LABELS_MATCH,
  PATH_MATCH,
  PRIORITY_RANK,
  TASK_SELECT,
  type TaskRow,
} from "./records/index.js";
export {
  type LedgerRunStates,
  type LedgerStates,
  makeLedgerStates,
  parseActor,
  projectSummary,
  projectTask,
  taskState,
  titleOf,
} from "./records/index.js";
export {
  type ActivityEntry,
  cursorFields,
  cursorSequence,
  decodeMessageRow,
  MESSAGE_COLUMNS,
  REPLY_COUNT,
} from "./records/index.js";

/** One task as stored, with whether its claim lapsed at `now`; `workspaceId` scopes a Session's call. */
export const readTaskRow = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly taskId: string;
    readonly workspaceId?: string;
  },
): TaskRow => {
  const row = database
    .prepare(`${TASK_SELECT} AND th.thread_id = :taskId`)
    .get({ now: input.now, taskId: input.taskId });
  if (row === undefined) throw taskNotFound();
  const task = decodeTaskRow(row);
  if (input.workspaceId !== undefined && task.workspaceId !== input.workspaceId)
    throw taskNotFound();
  return task;
};

/** A task's text and labels: its root message, which no change rewrites. */
export const readTaskBody = (
  database: DatabaseSync,
  taskId: string,
): Pick<BoardTask, "labels" | "text"> => {
  const row = database
    .prepare(
      "SELECT body AS text, labels AS labelsJson FROM board_messages WHERE message_id = ?",
    )
    .get(taskId);
  if (row === undefined) throw taskNotFound();
  const { labelsJson, text } = decodeBody(row);
  return { labels: decodeLabels(decodeJson(labelsJson)), text };
};

/** The board's view of a Node database: its tables and the Run ledger's derived states. */
export type BoardSource = {
  readonly database: DatabaseSync;
  readonly readLedgerRun: LedgerRunStates;
};

/**
 * One page of a thread's messages in order, root first: those after the
 * cursor, at most `limit`, and the cursor of the last one when more follow.
 * Thread show and task show both read a thread's messages through it.
 */
export const readMessagePage = (
  database: DatabaseSync,
  threadId: string,
  {
    afterCursor,
    limit = MAX_BOARD_THREAD_MESSAGES,
  }: { readonly afterCursor?: string; readonly limit?: number },
): {
  readonly messages: readonly BoardMessage[];
  readonly nextCursor?: string;
} => {
  const rows = database
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM board_messages
       WHERE thread_id = :threadId AND sequence > :after
       ORDER BY sequence LIMIT :limit`,
    )
    .all({
      after: cursorSequence(afterCursor),
      limit: limit + 1,
      threadId,
    })
    .map((row) => decodeMessageRow(row));
  return {
    messages: rows.slice(0, limit).map(({ message }) => message),
    ...cursorFields(rows, limit, ({ sequence }) => sequence),
  };
};

export const appendActivity = (
  database: DatabaseSync,
  entry: ActivityEntry,
): void => {
  database
    .prepare(
      `INSERT INTO board_task_activity(task_id, revision, actor, origin, kind,
         fields, command_id, at) VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      entry.taskId,
      Number(entry.revision),
      JSON.stringify(entry.actor),
      entry.origin,
      entry.kind,
      entry.fields === undefined ? "" : JSON.stringify(entry.fields),
      entry.commandId,
      entry.at,
    );
};

/** A task's newest activity entries, oldest first. */
export const readActivity = (
  database: DatabaseSync,
  taskId: string,
): readonly BoardTaskActivity[] =>
  database
    .prepare(
      `SELECT actorJson, at, fieldsJson, kind, origin, revision
       FROM (SELECT sequence, actor AS actorJson, at,
         fields AS fieldsJson, kind, origin, revision
       FROM board_task_activity WHERE task_id = ?
       ORDER BY sequence DESC LIMIT ?) ORDER BY sequence`,
    )
    .all(taskId, MAX_BOARD_THREAD_MESSAGES)
    .map((row) => {
      const { actorJson, fieldsJson, revision, ...entry } =
        Schema.decodeUnknownSync(activityRowSchema)(row);
      return boardTaskActivitySchema.parse({
        ...entry,
        actor: decodeJson(actorJson),
        ...(fieldsJson === null ? {} : { fields: decodeJson(fieldsJson) }),
        revision: String(revision),
      });
    });

export const readReplyCount = (
  database: DatabaseSync,
  threadId: string,
): number =>
  Schema.decodeUnknownSync(Schema.Struct({ replyCount: Schema.Number }))(
    database
      .prepare(
        `SELECT ${REPLY_COUNT} AS replyCount FROM board_threads th
         WHERE th.thread_id = ?`,
      )
      .get(threadId),
  ).replyCount;

export const requireWorkspace = (
  database: DatabaseSync,
  workspaceId: string,
): void => {
  const found = database
    .prepare("SELECT 1 AS found FROM workspaces WHERE workspace_id = ?")
    .get(workspaceId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Workspace was not found.",
    );
};
