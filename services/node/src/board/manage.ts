import { BOARD_TASK_UPDATE_FIELDS } from "@maiaos/protocol";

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
  leaseEnd,
  requireBoardTask,
  requireRevision,
  requireState,
  requireWithinLimits,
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
import { readTaskBody, type TaskRow } from "./records.js";

/**
 * The owner's changes to a board task (BRD-1n): assign, promote a thread and
 * replace needs, and a person's update (TASK-MODEL-1). An assign and an
 * update run through the kernel; the others run here. Each one checks
 * everything before its first write, so a refusal changes nothing, and each
 * records the task's receipt, event and activity entry.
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

/**
 * Keeps the task for one Agent of the Workspace's Project or for a person,
 * or with `pool` returns it to anyone who can claim it. The kernel runs it
 * inside the open transaction, after it refused a Session.
 */
export const assignTask = (
  context: Context,
  request: Request<"board.task.assign">,
) => {
  const { as, assignee, expectedRevision, personAssignee, taskId } =
    request.parameters;
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  requireState(row, [...UNHELD, "triage"], "an assign");
  if (assignee !== undefined)
    requireWorkspaceAgent(
      context.database,
      { agentId: assignee, workspaceId: row.workspaceId },
      (message) => makeNodeRuntimeError("resource_not_found", message),
    );
  writeTask(context, row, {
    assignments:
      "assignee = NULLIF(:assignee, ''), person_assignee = NULLIF(:person, '')",
    values: { assignee: assignee ?? "", person: personAssignee ?? "" },
  });
  const kept =
    assignee === undefined && personAssignee === undefined
      ? { pool: true }
      : { assignee, personAssignee };
  return commit(context, request, {
    event: { actor: boardActorOf(context.caller, as), ...kept },
    kind: "assigned",
    task: reread(context, taskId),
  });
};

/** Where each state an update moves to starts from: accept takes intake or a hold to the backlog. */
const UPDATE_FROM = {
  accepted: ["triage", "blocked"],
  claimed: ["in_review"],
  ["in_review"]: ["claimed"],
} as const;

/**
 * The SQL each state an update moves to writes. An accepted task waits while
 * a task it needs has not completed; a lease claim back from review whose
 * lease ended gets a fresh default lease, so the move never reads `ready`.
 */
const UPDATE_STATE = {
  accepted: `state = ${STATE_BY_NEEDS}, ${CLEAR_CLAIM}`,
  claimed: `state = 'claimed', lease_expires_at = CASE
    WHEN lease_expires_at <= :now THEN :renewedLease
    ELSE lease_expires_at END`,
  ["in_review"]: "state = 'in_review'",
} as const;

/** What the state SQL binds: a move back to `claimed` binds the lease it may renew. */
const stateValues = (
  context: Context,
  state: Request<"board.task.update">["parameters"]["state"],
): Readonly<Record<string, string>> =>
  state === "claimed" ? { renewedLease: leaseEnd(context.now) } : {};

/** The root message's text and labels and the thread's path, in place, within the message limits. */
const writeContent = (
  context: Context,
  row: TaskRow,
  { labels, path, taskId, text }: Request<"board.task.update">["parameters"],
): void => {
  const body = readTaskBody(context.database, taskId);
  requireWithinLimits({
    labels: labels ?? body.labels,
    text: text ?? body.text,
  });
  context.database
    .prepare(
      "UPDATE board_messages SET body = ?, labels = ? WHERE message_id = ?",
    )
    .run(text ?? body.text, JSON.stringify(labels ?? body.labels), taskId);
  context.database
    .prepare("UPDATE board_threads SET path = ? WHERE thread_id = ?")
    .run(path ?? row.path, taskId);
};

/**
 * A person's change to a task's text, labels, path or priority, or a move
 * of its state, under its revision. The root message and the thread change
 * in place; the activity entry names each field, and the text it replaced
 * is not kept. The kernel runs it inside the open transaction, after it
 * refused a Session.
 */
export const updateTask = (
  context: Context,
  request: Request<"board.task.update">,
) => {
  const { parameters } = request;
  const { expectedRevision, priority, state, taskId } = parameters;
  const row = requireBoardTask(context, taskId);
  requireRevision(row, expectedRevision);
  if (state !== undefined)
    requireState(row, UPDATE_FROM[state], `an update to ${state}`);
  writeContent(context, row, parameters);
  writeTask(context, row, {
    assignments: [
      "priority = COALESCE(NULLIF(:priority, ''), priority)",
      ...(state === undefined ? [] : [UPDATE_STATE[state]]),
    ].join(", "),
    values: { priority: priority ?? "", ...stateValues(context, state) },
  });
  const fields = BOARD_TASK_UPDATE_FIELDS.filter(
    (field) => parameters[field] !== undefined,
  );
  return commit(context, request, {
    event: { actor: boardActorOf(context.caller, parameters.as), fields },
    fields,
    kind: "updated",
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
    kind: "promoted",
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
    kind: "needs.replaced",
    task: reread(context, taskId),
  });
};

/** Every owner's change but an assign or an update, which go through the kernel. */
export type BoardLegacyManageRequest = Exclude<
  BoardManageRequest,
  Request<"board.task.assign" | "board.task.update">
>;

const apply = (
  context: Context,
  request: BoardLegacyManageRequest,
): BoardResult => {
  switch (request.method) {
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
  request: BoardLegacyManageRequest,
): BoardResult => runTaskCommand(context, request, apply);
