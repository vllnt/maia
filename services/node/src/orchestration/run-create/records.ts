import type { OrchestrationRunCreateParameters } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  id,
  ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
  type OrchestrationDatabase,
  requireTerminalAuthority,
  updateAggregateRevision,
} from "../storage/index.js";

export type RunRecordInput = {
  readonly attemptId: string;
  readonly database: OrchestrationDatabase;
  readonly dispatchId: string;
  readonly initialDeliveryId: string;
  readonly parameters: OrchestrationRunCreateParameters;
  readonly recordedAt: string;
  readonly runId: string;
  readonly taskIds: ReadonlyMap<string, string>;
};

const requireTaskIdentity = (
  input: RunRecordInput,
  clientKey: string,
): string => {
  const taskId = input.taskIds.get(clientKey);
  if (taskId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The admitted Task identity is missing.",
    );
  }
  return taskId;
};

const insertRunRecord = (
  input: RunRecordInput,
  rootTaskId: string,
  dispatchTaskId: string,
): void => {
  input.database
    .prepare(
      `INSERT INTO orchestration_runs(
        run_id, workspace_id, terminal_id, root_task_id, dispatch_task_id,
        coordinator_actor_id, coordinator_epoch, state, revision,
        message_content_bytes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'actor_local_user', 1, 'active', 1, 0, ?, ?)`,
    )
    .run(
      input.runId,
      input.parameters.workspaceId,
      input.parameters.terminalId,
      rootTaskId,
      dispatchTaskId,
      input.recordedAt,
      input.recordedAt,
    );
};

const insertTaskRecords = (input: RunRecordInput): void => {
  input.parameters.graph.tasks.forEach((task) => {
    input.database
      .prepare(
        `INSERT INTO orchestration_tasks(
          task_id, run_id, client_key, workspace_id, objective,
          state, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        requireTaskIdentity(input, task.clientKey),
        input.runId,
        task.clientKey,
        input.parameters.workspaceId,
        task.objective,
        task.clientKey === input.parameters.graph.dispatchTaskKey
          ? "active"
          : "pending",
        input.recordedAt,
        input.recordedAt,
      );
  });
};

const insertTaskDependencyRecords = (input: RunRecordInput): void => {
  input.parameters.graph.tasks.forEach((task) => {
    task.dependsOn.forEach((dependencyKey, position) => {
      input.database
        .prepare(
          `INSERT INTO orchestration_task_dependencies(
            run_id, task_id, dependency_task_id, position
          ) VALUES (?, ?, ?, ?)`,
        )
        .run(
          input.runId,
          requireTaskIdentity(input, task.clientKey),
          requireTaskIdentity(input, dependencyKey),
          position,
        );
    });
  });
};

const insertAttemptRecord = (
  input: RunRecordInput,
  dispatchTaskId: string,
): void => {
  input.database
    .prepare(
      `INSERT INTO orchestration_attempts(
        attempt_id, run_id, task_id, ordinal, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, 1, 'active', 1, ?, ?)`,
    )
    .run(
      input.attemptId,
      input.runId,
      dispatchTaskId,
      input.recordedAt,
      input.recordedAt,
    );
};

const insertDispatchRecord = (
  input: RunRecordInput,
  dispatchTaskId: string,
): void => {
  input.database
    .prepare(
      `INSERT INTO orchestration_dispatches(
        dispatch_id, run_id, task_id, attempt_id, terminal_id,
        state, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
    )
    .run(
      input.dispatchId,
      input.runId,
      dispatchTaskId,
      input.attemptId,
      input.parameters.terminalId,
      input.recordedAt,
      input.recordedAt,
    );
};

type MailboxRecordInput = {
  readonly database: OrchestrationDatabase;
  readonly id: string;
  readonly ownerId: string;
  readonly ownerKind: "dispatch" | "run";
  readonly recordedAt: string;
  readonly runId: string;
};

const insertMailboxRecord = (input: MailboxRecordInput): void => {
  const isRun = input.ownerKind === "run";
  input.database
    .prepare(
      `INSERT INTO orchestration_mailboxes(
        mailbox_id, run_id, owner_kind, owner_id, run_owner_id,
        dispatch_owner_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?,
        CASE WHEN ? = 1 THEN ? ELSE NULL END,
        CASE WHEN ? = 0 THEN ? ELSE NULL END, ?, ?)`,
    )
    .run(
      input.id,
      input.runId,
      input.ownerKind,
      input.ownerId,
      Number(isRun),
      input.ownerId,
      Number(isRun),
      input.ownerId,
      input.recordedAt,
      input.recordedAt,
    );
  updateAggregateRevision(input.database, {
    aggregateId: input.id,
    aggregateType: ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
    revision: 1n,
  });
};

const insertMailboxRecords = (input: RunRecordInput): void => {
  insertMailboxRecord({
    database: input.database,
    id: id("mailbox"),
    ownerId: input.runId,
    ownerKind: "run",
    recordedAt: input.recordedAt,
    runId: input.runId,
  });
  insertMailboxRecord({
    database: input.database,
    id: id("mailbox"),
    ownerId: input.dispatchId,
    ownerKind: "dispatch",
    recordedAt: input.recordedAt,
    runId: input.runId,
  });
};

export const insertRunRecords = (input: RunRecordInput): void => {
  requireTerminalAuthority(
    input.database,
    input.parameters.workspaceId,
    input.parameters.terminalId,
  );
  const rootTaskId = requireTaskIdentity(
    input,
    input.parameters.graph.rootTaskKey,
  );
  const dispatchTaskId = requireTaskIdentity(
    input,
    input.parameters.graph.dispatchTaskKey,
  );
  insertRunRecord(input, rootTaskId, dispatchTaskId);
  insertTaskRecords(input);
  insertTaskDependencyRecords(input);
  insertAttemptRecord(input, dispatchTaskId);
  insertDispatchRecord(input, dispatchTaskId);
  insertMailboxRecords(input);
};
