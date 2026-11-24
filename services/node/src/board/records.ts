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
const LAPSED = `(t.state = 'claimed' AND (t.lease_expires_at <= :now
  OR t.claimant_session_ended = 1))`;

/** The state a board task reads in now. */
export const EFFECTIVE_STATE = `CASE WHEN ${LAPSED} THEN 'ready' ELSE t.state END`;

/** Task threads with their root message, and the task row or the ledger task. */
export const TASK_SELECT = `
SELECT th.thread_id AS id, th.sequence, th.path, th.created_at AS createdAt,
  b.workspace_id AS workspaceId,
  m.body AS text, m.labels AS labelsJson, m.author AS authorJson,
  t.state, t.revision, t.claimant AS claimantJson,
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

const parseActor = (json: string): BoardActor =>
  boardActorSchema.parse(decodeJson(json));

/** The first line with text, cut to whole characters within the title bound in UTF-16 code units. */
const titleOf = (text: string): string => {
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

const taskState = (row: TaskRow, ledger: LedgerStates): BoardTaskState => {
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
  return {
    ...(row.authorJson === null ? {} : { author: parseActor(row.authorJson) }),
    ...claimOf(row, state),
    createdAt: row.createdAt,
    id: row.id,
    labels: decodeLabels(decodeJson(row.labelsJson)),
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
  text: Schema.String,
  threadId: Schema.String,
});

/** A thread's messages, root first, within the read bound. */
export const readThreadMessages = (
  database: DatabaseSync,
  threadId: string,
): readonly BoardMessage[] =>
  database
    .prepare(
      `SELECT message_id AS id, thread_id AS threadId, author AS authorJson,
         body AS text, labels AS labelsJson, links AS linksJson,
         created_at AS createdAt
       FROM board_messages WHERE thread_id = ? ORDER BY sequence LIMIT ?`,
    )
    .all(threadId, MAX_BOARD_THREAD_MESSAGES)
    .map((row) => {
      const message = Schema.decodeUnknownSync(messageRowSchema)(row);
      return boardMessageSchema.parse({
        ...(message.authorJson === null
          ? {}
          : { author: decodeJson(message.authorJson) }),
        createdAt: message.createdAt,
        id: message.id,
        labels: decodeJson(message.labelsJson),
        links: decodeJson(message.linksJson),
        schemaVersion: BOARD_SCHEMA_VERSION,
        text: message.text,
        threadId: message.threadId,
      });
    });
