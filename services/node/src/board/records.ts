import type { DatabaseSync } from "node:sqlite";

import {
  BOARD_SCHEMA_VERSION,
  BOARD_TASK_STATE_OF_LEDGER_STATE,
  type BoardActor,
  boardActorSchema,
  type BoardMessage,
  boardMessageSchema,
  type BoardTask,
  type BoardTaskState,
  type BoardTaskSummary,
  MAX_BOARD_TASK_TITLE_LENGTH,
  MAX_BOARD_THREAD_MESSAGES,
  type RunLedgerTaskSummary,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

const taskRowSchema = Schema.Struct({
  assignee: Schema.NullOr(Schema.String),
  authorJson: Schema.NullOr(Schema.String),
  claimantJson: Schema.NullOr(Schema.String),
  claimedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  id: Schema.String,
  labelsJson: Schema.String,
  lapsed: Schema.Number,
  leaseExpiresAt: Schema.NullOr(Schema.String),
  ledgerRevision: Schema.NullOr(Schema.Number),
  ledgerUpdatedAt: Schema.NullOr(Schema.String),
  needsJson: Schema.String,
  outcome: Schema.NullOr(Schema.String),
  path: Schema.String,
  revision: Schema.NullOr(Schema.Number),
  runId: Schema.NullOr(Schema.String),
  sequence: Schema.Number,
  state: Schema.NullOr(Schema.String),
  text: Schema.String,
  tokenDigest: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  workspaceId: Schema.String,
});
export type TaskRow = typeof taskRowSchema.Type;
const decodeTaskRow = Schema.decodeUnknownSync(taskRowSchema);

/**
 * A claim lapses when its lease ends or its claimant Session ended after it
 * claimed: stopped, failed or deleted, even if the Session resumed since.
 * Reads and claims treat a lapsed claim as ready, so no timer writes.
 */
export const LAPSED = `(t.state = 'claimed' AND (t.lease_expires_at <= :now
  OR t.claimant_session_ended = 1))`;

/** A claim a Session holds now: made by a Session, not lapsed. */
export const HELD = `(t.state = 'claimed' AND t.claimant_session_id IS NOT NULL
  AND NOT ${LAPSED})`;

/** The state a board task reads in now. */
export const EFFECTIVE_STATE = `CASE WHEN ${LAPSED} THEN 'ready' ELSE t.state END`;

/** Task threads with their root message, the task row or the ledger task, and the tasks it needs in order. */
export const TASK_SELECT = `
SELECT th.thread_id AS id, th.sequence, th.path, th.created_at AS createdAt,
  b.workspace_id AS workspaceId,
  m.body AS text, m.labels AS labelsJson, m.author AS authorJson,
  t.state, t.revision, t.assignee, t.claimant AS claimantJson,
  (SELECT json_group_array(n.needed_task_id ORDER BY n.position)
   FROM board_task_needs n WHERE n.task_id = th.thread_id) AS needsJson,
  t.claim_token_digest AS tokenDigest, t.claimed_at AS claimedAt,
  t.lease_expires_at AS leaseExpiresAt, t.outcome, t.updated_at AS updatedAt,
  lt.run_id AS runId, lt.revision AS ledgerRevision, lt.updated_at AS ledgerUpdatedAt,
  CASE WHEN ${LAPSED} THEN 1 ELSE 0 END AS lapsed
FROM board_threads th
JOIN boards b ON b.board_id = th.board_id
JOIN board_messages m ON m.message_id = th.thread_id
LEFT JOIN board_tasks t ON t.thread_id = th.thread_id
LEFT JOIN run_ledger_tasks lt ON lt.task_id = th.ledger_task_id
WHERE (t.thread_id IS NOT NULL OR th.ledger_task_id IS NOT NULL)`;

/** Labels a task must all carry, matched on key and value against its root message. */
export const LABELS_MATCH = `NOT EXISTS (
  SELECT 1 FROM json_each(:labels) AS want WHERE NOT EXISTS (
    SELECT 1 FROM json_each(m.labels) AS have
    WHERE json_extract(have.value, '$.key') = json_extract(want.value, '$.key')
      AND json_extract(have.value, '$.value') = json_extract(want.value, '$.value')))`;

/** The path itself and every path below it, on whole segments; `''` matches every path. */
export const PATH_MATCH = `(:path = '' OR th.path = :path
  OR substr(th.path, 1, length(:path) + 1) = :path || '/')`;

export const decodeTaskRows = (rows: readonly unknown[]): readonly TaskRow[] =>
  rows.map((row) => decodeTaskRow(row));

const taskNotFound = () =>
  makeNodeRuntimeError("resource_not_found", "The board task was not found.");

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

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const labelsSchema = Schema.Array(
  Schema.Struct({ key: Schema.String, value: Schema.String }),
);
const decodeLabels = Schema.decodeUnknownSync(labelsSchema);
const decodeNeeds = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeBody = Schema.decodeUnknownSync(
  Schema.Struct({ labelsJson: Schema.String, text: Schema.String }),
);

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

export const parseActor = (json: string): BoardActor =>
  boardActorSchema.parse(decodeJson(json));

/** The first line with text, cut to whole characters within the title bound in UTF-16 code units. */
export const titleOf = (text: string): string => {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line === undefined
    ? "untitled"
    : Array.from(line, (character) => character).reduce(
        (kept, character) =>
          kept.length + character.length <= MAX_BOARD_TASK_TITLE_LENGTH
            ? kept + character
            : kept,
        "",
      );
};

/** A Run ledger task's board state, from the ledger's own derivation. */
export type LedgerStates = (runId: string, taskId: string) => BoardTaskState;

/** One Run's task states as the ledger derives them; the Node passes the ledger's reader in. */
export type LedgerRunStates = (
  runId: string,
) => ReadonlyMap<string, RunLedgerTaskSummary["state"]>;

/** The board's view of a Node database: its tables and the Run ledger's derived states. */
export type BoardSource = {
  readonly database: DatabaseSync;
  readonly readLedgerRun: LedgerRunStates;
};

export const makeLedgerStates = (readRun: LedgerRunStates): LedgerStates => {
  const runs = new Map<string, ReturnType<LedgerRunStates>>();
  return (runId, taskId) => {
    const states = runs.get(runId) ?? readRun(runId);
    runs.set(runId, states);
    return BOARD_TASK_STATE_OF_LEDGER_STATE[states.get(taskId) ?? "blocked"];
  };
};

export const taskState = (
  row: Pick<TaskRow, "id" | "lapsed" | "runId" | "state">,
  ledger: LedgerStates,
): BoardTaskState => {
  if (row.runId !== null) return ledger(row.runId, row.id);
  if (row.lapsed === 1) return "ready";
  return Schema.decodeUnknownSync(
    Schema.Literals([
      "waiting",
      "ready",
      "claimed",
      "blocked",
      "completed",
      "failed",
      "cancelled",
    ]),
  )(row.state);
};

/** A live board claim: a claimed task's claimant and lease; a Run ledger task shows none. */
const claimOf = (
  row: TaskRow,
  state: BoardTaskState,
): Pick<BoardTaskSummary, "claim"> => {
  const { claimantJson, claimedAt, leaseExpiresAt, runId } = row;
  return state === "claimed" &&
    runId === null &&
    claimantJson !== null &&
    claimedAt !== null &&
    leaseExpiresAt !== null
    ? {
        claim: {
          claimant: parseActor(claimantJson),
          claimedAt,
          leaseExpiresAt,
        },
      }
    : {};
};

export const projectSummary = (
  row: TaskRow,
  ledger: LedgerStates,
): BoardTaskSummary => {
  const state = taskState(row, ledger);
  const needs = decodeNeeds(row.needsJson);
  return {
    ...(row.assignee === null ? {} : { assignee: row.assignee }),
    ...(row.authorJson === null ? {} : { author: parseActor(row.authorJson) }),
    ...claimOf(row, state),
    createdAt: row.createdAt,
    id: row.id,
    labels: decodeLabels(decodeJson(row.labelsJson)),
    ...(needs.length === 0 ? {} : { needs }),
    ownedBy: row.runId === null ? "board" : "run-ledger",
    path: row.path,
    revision: String(row.revision ?? row.ledgerRevision ?? 1),
    schemaVersion: BOARD_SCHEMA_VERSION,
    state,
    title: titleOf(row.text),
    updatedAt: row.updatedAt ?? row.ledgerUpdatedAt ?? row.createdAt,
    workspaceId: row.workspaceId,
  };
};

/** A completed task's result or a failed task's reason. */
const outcomeOf = (
  outcome: null | string,
  state: BoardTaskState,
): Pick<BoardTask, "reason" | "result"> => {
  if (outcome === null) return {};
  if (state === "completed") return { result: outcome };
  return state === "failed" ? { reason: outcome } : {};
};

export const projectTask = (row: TaskRow, ledger: LedgerStates): BoardTask => {
  const summary = projectSummary(row, ledger);
  return {
    ...summary,
    ...outcomeOf(row.outcome, summary.state),
    text: row.text,
  };
};

const messageRowSchema = Schema.Struct({
  authorJson: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  id: Schema.String,
  labelsJson: Schema.String,
  linksJson: Schema.String,
  sequence: Schema.Number,
  text: Schema.String,
  threadId: Schema.String,
});

/** The columns a message row decodes from; `sequence` orders a thread and pages it. */
export const MESSAGE_COLUMNS = `sequence, message_id AS id, thread_id AS threadId,
  author AS authorJson, body AS text, labels AS labelsJson, links AS linksJson,
  created_at AS createdAt`;

/** A stored message and its place in the board's message order. */
export const decodeMessageRow = (
  row: unknown,
): { readonly message: BoardMessage; readonly sequence: number } => {
  const stored = Schema.decodeUnknownSync(messageRowSchema)(row);
  return {
    message: boardMessageSchema.parse({
      ...(stored.authorJson === null
        ? {}
        : { author: decodeJson(stored.authorJson) }),
      createdAt: stored.createdAt,
      id: stored.id,
      labels: decodeJson(stored.labelsJson),
      links: decodeJson(stored.linksJson),
      schemaVersion: BOARD_SCHEMA_VERSION,
      text: stored.text,
      threadId: stored.threadId,
    }),
    sequence: stored.sequence,
  };
};

/** A cursor is the sequence of the last row of a page, kept as text; the Node refuses any other text. */
export const cursorSequence = (afterCursor: string | undefined): number => {
  if (afterCursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d{0,15})$/u.test(afterCursor))
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The board cursor is not one this Node issued.",
    );
  return Number(afterCursor);
};

/** The cursor of the last row on the page, when more rows follow it; `rows` holds one row more than the page. */
export const cursorFields = <TRow>(
  rows: readonly TRow[],
  limit: number,
  sequenceOf: (row: TRow) => number,
): { readonly nextCursor?: string } => {
  const last = rows.slice(0, limit).at(-1);
  return rows.length > limit && last !== undefined
    ? { nextCursor: String(sequenceOf(last)) }
    : {};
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

/** A thread's replies, counted for the thread row `th`: its messages after the root. */
export const REPLY_COUNT = `(SELECT count(*) - 1 FROM board_messages r
  WHERE r.thread_id = th.thread_id)`;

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
