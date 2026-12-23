import type { DatabaseSync } from "node:sqlite";

import { BOARD_TASK_AGGREGATE_TYPE, type BoardActor } from "@maiaos/protocol";
import { Schema } from "effect";

import { findAgent, sessionAgentRefusal } from "../../agents/record/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import { appendActivity, readTaskRow } from "../records/index.js";

import { requireBoardGraph } from "./graph.js";

/**
 * Board task dependencies (BRD-1c). A task that needs others is `waiting`
 * until every one of them completed: the settle that completes the last one
 * readies it in the same transaction, with no timer. A failed or
 * cancelled task readies nothing. A reopen of a completed task leaves the
 * tasks it readied as they are.
 */

/** A row of `board_tasks` aliased `t` whose needs have not all completed. */
const UNMET = `EXISTS (
  SELECT 1 FROM board_task_needs n JOIN board_tasks p ON p.thread_id = n.needed_task_id
  WHERE n.task_id = t.thread_id AND p.state <> 'completed')`;

/** The state a created or reopened task starts in: waiting while a task it needs has not completed. */
export const STATE_BY_NEEDS = `CASE WHEN ${UNMET} THEN 'waiting' ELSE 'ready' END`;

/** A need is a board task of the Workspace, never a Run ledger task. Answers whether it completed. */
const neededTaskCompleted = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly taskId: string;
    readonly workspaceId: string;
  },
): boolean => {
  const row = readTaskRow(database, input);
  if (row.runId !== null)
    throw makeNodeRuntimeError(
      "board_ledger_owned",
      `The task ${input.taskId} belongs to a Run ledger; a board task cannot wait on it.`,
    );
  return row.state === "completed";
};

/**
 * Each task a create, promote or needs replace sets as `taskId`'s needs: a
 * board task of the same Workspace, never a Run ledger task, whose
 * completion the Run ledger records without the board. Then the board graph
 * check runs; `existing` marks a needs replace of a stored task. Answers
 * whether every need has completed.
 */
export const requireNeededTasks = (
  database: DatabaseSync,
  input: {
    readonly existing?: boolean;
    readonly needs: readonly string[];
    readonly now: string;
    readonly taskId: string;
    readonly workspaceId: string;
  },
): boolean => {
  const { existing = false, needs, now, taskId, workspaceId } = input;
  const completed = needs
    .map((need) =>
      neededTaskCompleted(database, { now, taskId: need, workspaceId }),
    )
    .every(Boolean);
  requireBoardGraph(database, {
    existing,
    tasks: [{ id: taskId, needs }],
  });
  return completed;
};

const threadRowSchema = Schema.Struct({
  ledgerTaskId: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
  workspaceId: Schema.String,
});

const THREAD_ROW = `SELECT th.ledger_task_id AS ledgerTaskId, t.state, b.workspace_id AS workspaceId
  FROM board_threads th JOIN boards b ON b.board_id = th.board_id
  LEFT JOIN board_tasks t ON t.thread_id = th.thread_id
  WHERE th.thread_id = ?`;

/**
 * A thread of any board as stored: its Workspace, its task state (null for a
 * thread that is no task) and its Run ledger task, if any. Undefined when no thread
 * has the id.
 */
export const readBoardThread = (database: DatabaseSync, threadId: string) => {
  const row = database.prepare(THREAD_ROW).get(threadId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(threadRowSchema)(row);
};

const projectSchema = Schema.Struct({ projectId: Schema.String });

/**
 * An assignee is an Agent that can start a Session of the Project the task's
 * Workspace belongs to, by the rule a Session start applies: the latest
 * revision of an active Agent of that Project. Any other could never claim
 * the task. The refusal names the Agent.
 */
export const requireWorkspaceAgent = (
  database: DatabaseSync,
  input: { readonly agentId: string; readonly workspaceId: string },
  refuse: (message: string) => Error,
): void => {
  const { agentId, workspaceId } = input;
  const { projectId } = Schema.decodeUnknownSync(projectSchema)(
    database
      .prepare(
        "SELECT project_id AS projectId FROM workspaces WHERE workspace_id = ?",
      )
      .get(workspaceId),
  );
  const agent = findAgent(database, agentId);
  const refusal =
    agent === undefined ? "unknown" : sessionAgentRefusal(agent, projectId);
  if (refusal === "disabled")
    throw refuse(
      `The Agent ${agentId} is disabled, so none of its Sessions can claim the task.`,
    );
  if (refusal !== undefined)
    throw refuse(
      `The Agent ${agentId} is no Agent of this Workspace's Project.`,
    );
};

/** A new task's row at revision 1: in `triage` when asked, else `ready` when every task it needs completed, else `waiting`. */
export const insertTask = (
  database: DatabaseSync,
  task: {
    readonly assignee?: string;
    readonly id: string;
    readonly now: string;
    readonly priority?: string;
    readonly ready: boolean;
    readonly triage?: boolean;
  },
): void => {
  const state = task.ready ? "ready" : "waiting";
  database
    .prepare(
      `INSERT INTO board_tasks(thread_id, state, revision, assignee, priority,
         created_at, updated_at)
       VALUES (?, ?, 1, NULLIF(?, ''), ?, ?, ?)`,
    )
    .run(
      task.id,
      task.triage === true ? "triage" : state,
      task.assignee ?? "",
      task.priority ?? "normal",
      task.now,
      task.now,
    );
};

/** What a task needs, in the order given; every task named has its row already. */
export const insertNeeds = (
  database: DatabaseSync,
  taskId: string,
  needs: readonly string[],
): void => {
  const insert = database.prepare(
    "INSERT INTO board_task_needs(task_id, needed_task_id, position) VALUES (?, ?, ?)",
  );
  needs.forEach((neededTaskId, position) => {
    insert.run(taskId, neededTaskId, position);
  });
};

const readiedSchema = Schema.Array(
  Schema.Struct({ revision: Schema.Number, taskId: Schema.String }),
);

/** Readies each waiting task that needs `taskId` and nothing else unfinished. */
const READY_DEPENDENTS = `UPDATE board_tasks AS t
  SET state = 'ready', revision = revision + 1, updated_at = :now
  WHERE t.state = 'waiting' AND NOT ${UNMET}
    AND t.thread_id IN (
      SELECT task_id FROM board_task_needs WHERE needed_task_id = :taskId)
  RETURNING thread_id AS taskId, revision`;

type ReadyInput = {
  readonly actor: BoardActor;
  readonly commandId: string;
  readonly now: string;
  /** False when a Node signal, which keeps no receipt, completed the task: its events then name no command. */
  readonly receipted?: boolean;
  readonly taskId: string;
};

/** The `board.task.readied` event of one readied task, caused by the completing command. */
const appendReadiedEvent = (
  database: DatabaseSync,
  input: ReadyInput,
  { revision, taskId }: { readonly revision: number; readonly taskId: string },
): void => {
  appendDerivedEvent(database, {
    aggregateId: taskId,
    aggregateType: BOARD_TASK_AGGREGATE_TYPE,
    ...(input.receipted === false ? {} : { commandId: input.commandId }),
    kind: "board.task.readied",
    payloadJson: JSON.stringify({
      neededTaskId: input.taskId,
      revision: String(revision),
      state: "ready",
      taskId,
    }),
    recordedAt: input.now,
  });
};

/**
 * Readies each waiting task that needs `taskId` and nothing else unfinished,
 * one revision on, with a `board.task.readied` event the completing command
 * caused and an activity entry. Runs in the completing settle's transaction,
 * after its receipt.
 */
export const readyDependents = (
  database: DatabaseSync,
  input: ReadyInput,
): void => {
  const readied = Schema.decodeUnknownSync(readiedSchema)(
    database
      .prepare(READY_DEPENDENTS)
      .all({ now: input.now, taskId: input.taskId }),
  );
  readied.forEach(({ revision, taskId }) => {
    const { actor, commandId, now } = input;
    appendActivity(database, {
      actor,
      at: now,
      commandId,
      kind: "readied",
      origin: "node",
      revision,
      taskId,
    });
    appendReadiedEvent(database, input, { revision, taskId });
  });
};
