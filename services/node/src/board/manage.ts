import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  boardActorOf,
  type BoardManageRequest,
  type BoardResult,
} from "./contract.js";
import {
  CLEAR_CLAIM,
  commit,
  type Context,
  requireBoardTask,
  requireRevision,
  requireState,
  reread,
  runTaskCommand,
  writeTask,
} from "./mutations.js";
import {
  insertNeeds,
  insertTask,
  readBoardThread,
  requireNeededTasks,
  requireWorkspaceAgent,
  STATE_BY_NEEDS,
} from "./needs.js";

/**
 * The owner's changes to a board task (BRD-1n): assign, promote a thread and
 * replace needs. Each one checks everything before its first write, so a
 * refusal changes nothing, and each records the task's receipt and event.
 */

type Request<TMethod extends BoardManageRequest["method"]> = Extract<
  BoardManageRequest,
  { readonly method: TMethod }
>;

/** The states an owner changes a task from: no one holds it and it has not finished. */
const UNHELD = ["ready", "waiting"] as const;

/** The board's owner, the operator, makes these changes; a Session's credential never does. */
const requireOwner = (context: Context, change: string): void => {
  if (context.caller.session !== undefined)
    throw makeNodeRuntimeError(
      "role_denied",
      `A Session cannot ${change}; the board's owner does.`,
    );
};

/** Keeps the task for one Agent of the Workspace's Project, or with `pool` returns it to anyone who can claim it. */
const assignTask = (
  context: Context,
  request: Request<"board.task.assign">,
) => {
  const { as, assignee, expectedRevision, taskId } = request.parameters;
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  requireState(row, UNHELD, "an assign");
  if (assignee !== undefined)
    requireWorkspaceAgent(
      context.database,
      { agentId: assignee, workspaceId: row.workspaceId },
      (message) => makeNodeRuntimeError("resource_not_found", message),
    );
  writeTask(context, row, {
    assignments: "assignee = NULLIF(:assignee, '')",
    values: { assignee: assignee ?? "" },
  });
  return commit(context, request, {
    event: {
      actor: boardActorOf(context.caller, as),
      ...(assignee === undefined ? { pool: true } : { assignee }),
    },
    eventType: "board.task.assigned",
    task: reread(context, taskId),
  });
};

/** The thread is on the named Workspace's board, and is neither a task nor a Run ledger's. */
const requirePromotable = (
  context: Context,
  {
    threadId,
    workspaceId,
  }: { readonly threadId: string; readonly workspaceId: string },
): void => {
  const thread = readBoardThread(context.database, threadId);
  if (thread?.workspaceId !== workspaceId)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The board thread was not found on this Workspace's board.",
    );
  if (thread.ledgerTaskId !== null)
    throw makeNodeRuntimeError(
      "board_ledger_owned",
      "This thread is a Run ledger task; change it with the run.ledger commands.",
    );
  if (thread.state !== null)
    throw makeNodeRuntimeError(
      "board_state_conflict",
      "The thread is a task already; change it with the board tasks commands.",
    );
};

/**
 * A thread of the named Workspace's board that is no task, and no Run
 * ledger's, becomes a task with the same id: its root message, text and
 * author stay as they are.
 */
const promoteThread = (
  context: Context,
  request: Request<"board.task.promote">,
) => {
  const { as, needs = [], threadId, workspaceId } = request.parameters;
  requirePromotable(context, { threadId, workspaceId });
  const ready = requireNeededTasks(context.database, {
    needs,
    now: context.now,
    taskId: threadId,
    workspaceId,
  });
  insertTask(context.database, { id: threadId, now: context.now, ready });
  insertNeeds(context.database, threadId, needs);
  const task = reread(context, threadId);
  return commit(context, request, {
    event: { actor: boardActorOf(context.caller, as), path: task.path },
    eventType: "board.task.promoted",
    task,
  });
};

/** Replaces what the task waits on, then starts it `ready` when every new need completed, else `waiting`. */
const replaceNeeds = (
  context: Context,
  request: Request<"board.task.needs.replace">,
) => {
  const { as, expectedRevision, needs, taskId } = request.parameters;
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  requireState(row, UNHELD, "a needs change");
  requireNeededTasks(context.database, {
    existing: true,
    needs,
    now: context.now,
    taskId,
    workspaceId: row.workspaceId,
  });
  context.database
    .prepare("DELETE FROM board_task_needs WHERE task_id = ?")
    .run(taskId);
  insertNeeds(context.database, taskId, needs);
  writeTask(context, row, {
    assignments: `state = ${STATE_BY_NEEDS}, ${CLEAR_CLAIM}`,
    values: {},
  });
  return commit(context, request, {
    event: { actor: boardActorOf(context.caller, as), needs },
    eventType: "board.task.needs.replaced",
    task: reread(context, taskId),
  });
};

const apply = (context: Context, request: BoardManageRequest): BoardResult => {
  switch (request.method) {
    case "board.task.assign":
      requireOwner(context, "assign a task");
      return assignTask(context, request);
    case "board.task.needs.replace":
      requireOwner(context, "replace a task's needs");
      return replaceNeeds(context, request);
    case "board.task.promote":
      requireOwner(context, "turn a thread into a task");
      return promoteThread(context, request);
  }
};

/** One immediate transaction per command, as every task change: a recorded command id answers as before. */
export const manageBoard = (
  context: Omit<Context, "now"> & { readonly sampleNow: () => string },
  request: BoardManageRequest,
): BoardResult => runTaskCommand(context, request, apply);
