import type { DatabaseSync } from "node:sqlite";

import {
  RUN_LEDGER_AGGREGATE_TYPE,
  RUN_LEDGER_TASK_AGGREGATE_TYPE,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  projectRun,
  projectTaskSummaries,
  readLedgerRecords,
} from "../records/index.js";

import type { RunLedgerMutationRequest, RunLedgerResult } from "./contract.js";
import {
  commitLedgerCommand,
  type RunLedgerIdentifiers,
  type RunLedgerMutationContext,
  transactCommand,
} from "./journal.js";

type CreateRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.create" }
>;
type CreatedTask = CreateRequest["parameters"]["tasks"][number];

const requireWorkspace = (database: DatabaseSync, workspaceId: string) => {
  const found = database
    .prepare("SELECT 1 AS found FROM workspaces WHERE workspace_id = ?")
    .get(workspaceId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Workspace was not found.",
    );
};

const taskIdentifiers = (
  tasks: readonly CreatedTask[],
  ids: RunLedgerIdentifiers,
): ReadonlyMap<string, string> => {
  if (ids.taskIds.length !== tasks.length)
    throw new TypeError("Every Task needs one identifier.");
  return new Map(
    tasks.map((task, index) => [task.clientKey, ids.taskIds[index] ?? ""]),
  );
};

/** Tasks start at revision 1 in the journal too, so dispatch compares it. */
const insertTasks = (
  context: RunLedgerMutationContext,
  runId: string,
  input: {
    readonly ids: ReadonlyMap<string, string>;
    readonly tasks: readonly CreatedTask[];
  },
): void => {
  const insertTask = context.database.prepare(
    `INSERT INTO run_ledger_tasks(
       task_id, run_id, client_key, objective, revision, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 1, ?, ?)`,
  );
  const insertRevision = context.database.prepare(
    `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
     VALUES (?, ?, 1)`,
  );
  input.tasks.forEach((task) => {
    const taskId = input.ids.get(task.clientKey) ?? "";
    insertTask.run(
      taskId,
      runId,
      task.clientKey,
      task.objective,
      context.now,
      context.now,
    );
    insertRevision.run(RUN_LEDGER_TASK_AGGREGATE_TYPE, taskId);
  });
};

const insertDependencies = (
  database: DatabaseSync,
  runId: string,
  input: {
    readonly ids: ReadonlyMap<string, string>;
    readonly tasks: readonly CreatedTask[];
  },
): void => {
  const insert = database.prepare(
    `INSERT INTO run_ledger_task_dependencies(
       run_id, task_id, dependency_task_id, position
     ) VALUES (?, ?, ?, ?)`,
  );
  input.tasks.forEach((task) => {
    task.dependsOn.forEach((key, position) => {
      insert.run(
        runId,
        input.ids.get(task.clientKey) ?? "",
        input.ids.get(key) ?? "",
        position,
      );
    });
  });
};

const insertRun = (
  context: RunLedgerMutationContext,
  request: CreateRequest,
  ids: RunLedgerIdentifiers,
): void => {
  const { tasks, workspaceId } = request.parameters;
  requireWorkspace(context.database, workspaceId);
  context.database
    .prepare(
      `INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(ids.runId, workspaceId, tasks.length, context.now);
  const graph = { ids: taskIdentifiers(tasks, ids), tasks };
  insertTasks(context, ids.runId, graph);
  insertDependencies(context.database, ids.runId, graph);
};

/** One transaction records the Run, its Tasks and dependencies, and the receipt. */
export const createRunLedger = (
  context: RunLedgerMutationContext,
  request: CreateRequest,
  ids: RunLedgerIdentifiers,
): RunLedgerResult =>
  transactCommand(context, request, () => {
    insertRun(context, request, ids);
    const records = readLedgerRecords(context.database, ids.runId);
    return commitLedgerCommand(context, {
      aggregateId: ids.runId,
      aggregateType: RUN_LEDGER_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        runId: ids.runId,
        taskCount: records.tasks.length,
        workspaceId: records.run.workspaceId,
      }),
      eventType: "run.ledger.created",
      request,
      resultJson: JSON.stringify({
        run: projectRun(records),
        tasks: projectTaskSummaries(records),
      }),
    });
  });
