import type { DatabaseSync } from "node:sqlite";

import {
  BOARD_SCHEMA_VERSION,
  type BoardPathReadParameters,
  boardPathReadResultSchema,
  type BoardThreadShowParameters,
  boardThreadShowResultSchema,
  type BoardThreadSummary,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  boardActorOf,
  type BoardCaller,
  type BoardResult,
  type BoardThreadReadRequest,
} from "../contract/index.js";
import {
  type BoardSource,
  cursorFields,
  cursorSequence,
  EFFECTIVE_STATE,
  type LedgerStates,
  makeLedgerStates,
  parseActor,
  PATH_MATCH,
  projectSummary,
  readMessagePage,
  readTaskRow,
  REPLY_COUNT,
  requireWorkspace,
  taskState,
  titleOf,
} from "../records/index.js";

import { DEFAULT_PAGE_SIZE } from "./reads.js";

const threadRowSchema = Schema.Struct({
  authorJson: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  effectiveState: Schema.NullOr(Schema.String),
  id: Schema.String,
  lastActivityAt: Schema.String,
  lastSequence: Schema.Number,
  path: Schema.String,
  replyCount: Schema.Number,
  runId: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  text: Schema.String,
  workspaceId: Schema.String,
});
type ThreadRow = typeof threadRowSchema.Type;
const decodeThreadRow = Schema.decodeUnknownSync(threadRowSchema);

/**
 * Every thread, task or not, with its root message, its replies and its
 * newest message. The newest message's sequence orders thread activity, and
 * a new message always takes a higher one.
 */
const THREAD_SELECT = `
SELECT th.thread_id AS id, th.path, th.created_at AS createdAt,
  b.workspace_id AS workspaceId, m.body AS text, m.author AS authorJson,
  t.state, lt.run_id AS runId,
  ${EFFECTIVE_STATE} AS effectiveState,
  ${REPLY_COUNT} AS replyCount,
  (SELECT max(r.sequence) FROM board_messages r
    WHERE r.thread_id = th.thread_id) AS lastSequence,
  (SELECT r.created_at FROM board_messages r
    WHERE r.thread_id = th.thread_id ORDER BY r.sequence DESC LIMIT 1
  ) AS lastActivityAt
FROM board_threads th
JOIN boards b ON b.board_id = th.board_id
JOIN board_messages m ON m.message_id = th.thread_id
LEFT JOIN board_tasks t ON t.thread_id = th.thread_id
LEFT JOIN run_ledger_tasks lt ON lt.task_id = th.ledger_task_id`;

const READ_PAGE = `SELECT * FROM (${THREAD_SELECT}
  WHERE b.workspace_id = :workspaceId AND ${PATH_MATCH})
WHERE lastSequence < :after ORDER BY lastSequence DESC LIMIT :limit`;

const isTask = (row: ThreadRow): boolean =>
  row.runId !== null || row.state !== null;

const summaryOf = (
  row: ThreadRow,
  ledger: LedgerStates,
): BoardThreadSummary => ({
  ...(row.authorJson === null ? {} : { author: parseActor(row.authorJson) }),
  createdAt: row.createdAt,
  excerpt: titleOf(row.text),
  id: row.id,
  lastActivityAt: row.lastActivityAt,
  path: row.path,
  replyCount: row.replyCount,
  schemaVersion: BOARD_SCHEMA_VERSION,
  ...(isTask(row) ? { state: taskState(row, ledger) } : {}),
  workspaceId: row.workspaceId,
});

const threadNotFound = () =>
  makeNodeRuntimeError("resource_not_found", "The board thread was not found.");

const readThreadRow = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly threadId: string;
    readonly workspaceId?: string;
  },
): ThreadRow => {
  const found = database
    .prepare(`${THREAD_SELECT} WHERE th.thread_id = :threadId`)
    .get({ now: input.now, threadId: input.threadId });
  if (found === undefined) throw threadNotFound();
  const row = decodeThreadRow(found);
  if (input.workspaceId !== undefined && row.workspaceId !== input.workspaceId)
    throw threadNotFound();
  return row;
};

/** What every read of this file needs: the board's source, the caller and the clock. */
export type ReadContext = BoardSource & {
  readonly caller: BoardCaller;
  readonly now: string;
};

const requireOwnWorkspace = (
  caller: BoardCaller,
  workspaceId: string,
): void => {
  if (
    caller.session !== undefined &&
    caller.session.workspaceId !== workspaceId
  )
    throw makeNodeRuntimeError(
      "role_denied",
      "A Session reaches its own Workspace's board only.",
    );
};

/**
 * The threads under a path, newest activity first; a cursor is the last
 * item's activity order. A Workspace with no board yet reads as empty; an
 * unknown Workspace gets the refusal a post gets.
 */
const readPath = (
  { caller, database, now, readLedgerRun }: ReadContext,
  parameters: BoardPathReadParameters,
): BoardResult => {
  const { afterCursor, as, limit = DEFAULT_PAGE_SIZE } = parameters;
  const { path, workspaceId } = parameters;
  requireOwnWorkspace(caller, workspaceId);
  requireWorkspace(database, workspaceId);
  const rows = database
    .prepare(READ_PAGE)
    .all({
      after:
        afterCursor === undefined
          ? Number.MAX_SAFE_INTEGER
          : cursorSequence(afterCursor),
      limit: limit + 1,
      now,
      path,
      workspaceId,
    })
    .map((row) => decodeThreadRow(row));
  const ledger = makeLedgerStates(readLedgerRun);
  return boardPathReadResultSchema.parse({
    actor: boardActorOf(caller, as),
    items: rows.slice(0, limit).map((row) => summaryOf(row, ledger)),
    method: "board.path.read",
    ...cursorFields(rows, limit, (row) => row.lastSequence),
  });
};

/** A Session reads inside its own Workspace; an operator's read has no scope. */
const sessionScope = (
  caller: BoardCaller,
): { readonly workspaceId?: string } =>
  caller.session === undefined
    ? {}
    : { workspaceId: caller.session.workspaceId };

/** One thread: its messages in order, a page at a time, and its task when the thread has one. */
const showThread = (
  { caller, database, now, readLedgerRun }: ReadContext,
  parameters: BoardThreadShowParameters,
): BoardResult => {
  const { as, threadId } = parameters;
  const scope = sessionScope(caller);
  const row = readThreadRow(database, { now, threadId, ...scope });
  const ledger = makeLedgerStates(readLedgerRun);
  return boardThreadShowResultSchema.parse({
    actor: boardActorOf(caller, as),
    ...readMessagePage(database, row.id, parameters),
    method: "board.thread.show",
    ...(isTask(row)
      ? {
          task: projectSummary(
            readTaskRow(database, { now, taskId: row.id, ...scope }),
            ledger,
          ),
        }
      : {}),
    thread: summaryOf(row, ledger),
  });
};

/** Path reads and thread shows at `context.now`; a Session's call stays in its own Workspace. */
export const readBoardThreads = (
  context: ReadContext,
  request: BoardThreadReadRequest,
): BoardResult =>
  request.method === "board.path.read"
    ? readPath(context, request.parameters)
    : showThread(context, request.parameters);
