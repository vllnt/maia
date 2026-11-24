import type { DatabaseSync } from "node:sqlite";

import {
  type BoardTaskListParameters,
  type BoardTaskListResult,
  boardTaskListResultSchema,
  type BoardTaskShowResult,
  boardTaskShowResultSchema,
  type BoardTaskSummary,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  type BoardSource,
  decodeTaskRows,
  EFFECTIVE_STATE,
  LABELS_MATCH,
  makeLedgerStates,
  PATH_MATCH,
  projectSummary,
  projectTask,
  readTaskRow,
  readThreadMessages,
  TASK_SELECT,
  type TaskRow,
} from "./records.js";

const DEFAULT_PAGE_SIZE = 50;
/** Rows read per scan step; a Run ledger task's state filters after SQL, so a page may take more than one step. */
const SCAN_ROWS = 200;

const cursorSequence = (afterCursor: string | undefined): number => {
  if (afterCursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d{0,15})$/u.test(afterCursor))
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The board cursor is not one this Node issued.",
    );
  return Number(afterCursor);
};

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

const LIST_SCAN = `${TASK_SELECT} AND b.workspace_id = :workspaceId AND th.sequence > :after
  AND ${PATH_MATCH} AND ${LABELS_MATCH}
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
    const { labels = [], path, state, workspaceId } = parameters;
    return decodeTaskRows(
      database.prepare(LIST_SCAN).all({
        after,
        labels: JSON.stringify(labels),
        now,
        path: path ?? "",
        scan: SCAN_ROWS,
        state: state ?? "",
        workspaceId,
      }),
    );
  };

/** A Workspace's tasks, oldest first, filtered by path, state and labels at `now`. */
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

/** One task with its thread, root message first; `workspaceId` scopes a Session's read. */
export const showBoardTask = (
  { database, readLedgerRun }: BoardSource,
  input: {
    readonly now: string;
    readonly taskId: string;
    readonly workspaceId?: string;
  },
): BoardTaskShowResult =>
  boardTaskShowResultSchema.parse({
    messages: readThreadMessages(database, input.taskId),
    method: "board.task.show",
    task: projectTask(
      readTaskRow(database, input),
      makeLedgerStates(readLedgerRun),
    ),
  });
