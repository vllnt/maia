import type { DatabaseSync } from "node:sqlite";

import {
  type BoardHeldTask,
  boardHeldTaskSchema,
  type BoardTaskListParameters,
  type BoardTaskListResult,
  boardTaskListResultSchema,
  type BoardTaskShowResult,
  boardTaskShowResultSchema,
  type BoardTaskSummary,
  MAX_BOARD_HELD_TASKS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  type BoardSource,
  cursorSequence,
  decodeTaskRows,
  EFFECTIVE_STATE,
  HELD,
  LABELS_MATCH,
  makeLedgerStates,
  PATH_MATCH,
  projectSummary,
  projectTask,
  readActivity,
  readMessagePage,
  readReplyCount,
  readTaskRow,
  TASK_SELECT,
  type TaskRow,
  titleOf,
} from "../records/index.js";

export const DEFAULT_PAGE_SIZE = 50;
/** Rows read per scan step; a Run ledger task's state filters after SQL, so a page may take more than one step. */
const SCAN_ROWS = 200;

const pageResult = (
  items: readonly BoardTaskSummary[],
  last: number,
  more: boolean,
): BoardTaskListResult =>
  boardTaskListResultSchema.parse({
    items,
    method: "board.task.list",
    ...(more ? { nextCursor: String(last) } : {}),
  });

/** Tasks a Session holds, by that Session or by any Session of a Project; `''` skips a filter. */
const HOLDER_MATCH = `((:sessionId = '' AND :projectId = '') OR (${HELD}
  AND (:sessionId = '' OR t.claimant_session_id = :sessionId)
  AND (:projectId = '' OR t.claimant_session_id IN (
    SELECT s.session_id FROM sessions s
    JOIN workspaces w ON w.workspace_id = s.workspace_id
    WHERE w.project_id = :projectId))))`;

const LIST_SCAN = `${TASK_SELECT} AND (:workspaceId = '' OR b.workspace_id = :workspaceId)
  AND (:inProjectId = '' OR b.workspace_id IN (
    SELECT workspace_id FROM workspaces WHERE project_id = :inProjectId))
  AND th.sequence > :after AND ${PATH_MATCH} AND ${LABELS_MATCH} AND ${HOLDER_MATCH}
  AND (:state = '' OR th.ledger_task_id IS NOT NULL OR ${EFFECTIVE_STATE} = :state)
ORDER BY th.sequence LIMIT :scan`;

type Page = {
  readonly items: readonly BoardTaskSummary[];
  readonly last: number;
};

/**
 * Scans from `after` until the page holds `limit` matches or the rows end;
 * a Run ledger task's state filters here, after SQL.
 */
const scanPage = (
  scan: (after: number) => readonly TaskRow[],
  filter: (row: TaskRow) => BoardTaskSummary | undefined,
  input: {
    readonly after: number;
    readonly limit: number;
    readonly page: Page;
  },
): BoardTaskListResult => {
  const rows = scan(input.after);
  const matches = rows.flatMap((row) => {
    const task = filter(row);
    return task === undefined ? [] : [{ row, task }];
  });
  const room = input.limit - input.page.items.length;
  const taken = matches.slice(0, room);
  const page = {
    items: [...input.page.items, ...taken.map(({ task }) => task)],
    last: taken.at(-1)?.row.sequence ?? input.page.last,
  };
  if (matches.length > room) return pageResult(page.items, page.last, true);
  const tail = rows.at(-1);
  return rows.length < SCAN_ROWS || tail === undefined
    ? pageResult(page.items, page.last, false)
    : scanPage(scan, filter, { ...input, after: tail.sequence, page });
};

/** One scan step of a list's matching rows after a sequence. */
const scanRows =
  (database: DatabaseSync, parameters: BoardTaskListParameters, now: string) =>
  (after: number): readonly TaskRow[] => {
    const {
      inProjectId,
      labels = [],
      path,
      projectId,
      sessionId,
      state,
      workspaceId,
    } = parameters;
    return decodeTaskRows(
      database.prepare(LIST_SCAN).all({
        after,
        inProjectId: inProjectId ?? "",
        labels: JSON.stringify(labels),
        now,
        path: path ?? "",
        projectId: projectId ?? "",
        scan: SCAN_ROWS,
        sessionId: sessionId ?? "",
        state: state ?? "",
        workspaceId: workspaceId ?? "",
      }),
    );
  };

/** A Workspace's tasks or the tasks Sessions hold, oldest first, filtered by path, state and labels at `now`. */
export const listBoardTasks = (
  { database, readLedgerRun }: BoardSource,
  parameters: BoardTaskListParameters,
  now: string,
): BoardTaskListResult => {
  const ledger = makeLedgerStates(readLedgerRun);
  const { afterCursor, limit = DEFAULT_PAGE_SIZE, state } = parameters;
  return scanPage(
    scanRows(database, parameters, now),
    (row) => {
      const task = projectSummary(row, ledger);
      return state === undefined || task.state === state ? task : undefined;
    },
    { after: cursorSequence(afterCursor), limit, page: { items: [], last: 0 } },
  );
};

/**
 * One task with a page of its thread's messages, paged as thread show pages
 * them; `workspaceId` scopes a Session's read.
 */
export const showBoardTask = (
  { database, readLedgerRun }: BoardSource,
  input: {
    readonly afterCursor?: string;
    readonly limit?: number;
    readonly now: string;
    readonly taskId: string;
    readonly workspaceId?: string;
  },
): BoardTaskShowResult => {
  const task = projectTask(
    readTaskRow(database, input),
    makeLedgerStates(readLedgerRun),
  );
  return boardTaskShowResultSchema.parse({
    ...readMessagePage(database, task.id, input),
    activity: readActivity(database, task.id),
    method: "board.task.show",
    replyCount: readReplyCount(database, task.id),
    task,
  });
};

/** What a Session result says about the board tasks a Session holds. */
export type SessionHeldTasks = {
  readonly heldTaskCount: number;
  readonly heldTasks: readonly BoardHeldTask[];
};

const heldRowSchema = Schema.Struct({
  claimedAt: Schema.String,
  heldTaskCount: Schema.Number,
  id: Schema.String,
  leaseExpiresAt: Schema.NullOr(Schema.String),
  sessionId: Schema.String,
  text: Schema.String,
});
const decodeHeldRow = Schema.decodeUnknownSync(heldRowSchema);

/**
 * One query over the claimant Session index for every Session asked: each
 * one's held count and its newest `MAX_BOARD_HELD_TASKS` claims at `now`.
 */
export const HELD_SELECT = `SELECT sessionId, id, text, claimedAt, leaseExpiresAt, heldTaskCount
FROM (
  SELECT t.claimant_session_id AS sessionId, t.thread_id AS id, m.body AS text,
    t.claimed_at AS claimedAt, t.lease_expires_at AS leaseExpiresAt,
    count(*) OVER (PARTITION BY t.claimant_session_id) AS heldTaskCount,
    row_number() OVER (PARTITION BY t.claimant_session_id
      ORDER BY t.claimed_at DESC, th.sequence DESC) AS position
  FROM board_tasks t
  JOIN board_threads th ON th.thread_id = t.thread_id
  JOIN board_messages m ON m.message_id = t.thread_id
  WHERE t.claimant_session_id IN (SELECT value FROM json_each(:sessionIds))
    AND ${HELD})
WHERE position <= :most
ORDER BY sessionId, position`;

const heldTaskOf = (row: typeof heldRowSchema.Type): BoardHeldTask =>
  boardHeldTaskSchema.parse({
    claimedAt: row.claimedAt,
    id: row.id,
    ...(row.leaseExpiresAt === null
      ? {}
      : { leaseExpiresAt: row.leaseExpiresAt }),
    state: "claimed",
    title: titleOf(row.text),
  });

/** The board tasks each Session holds at `now`; a Session holding none holds 0. */
export const readHeldTasks = (
  database: DatabaseSync,
  sessionIds: readonly string[],
  now: string,
): ReadonlyMap<string, SessionHeldTasks> => {
  const rows =
    sessionIds.length === 0
      ? []
      : database
          .prepare(HELD_SELECT)
          .all({
            most: MAX_BOARD_HELD_TASKS,
            now,
            sessionIds: JSON.stringify(sessionIds),
          })
          .map((row) => decodeHeldRow(row));
  return new Map(
    sessionIds.map((sessionId) => {
      const mine = rows.filter((row) => row.sessionId === sessionId);
      return [
        sessionId,
        {
          heldTaskCount: mine[0]?.heldTaskCount ?? 0,
          heldTasks: mine.map(heldTaskOf),
        },
      ];
    }),
  );
};
