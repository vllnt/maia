import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { type OrchestrationDatabase, statementWithBigInts } from "./storage.js";

export const runRowSchema = Schema.Struct({
  coordinatorActorId: Schema.String,
  coordinatorEpoch: Schema.BigInt,
  createdAt: Schema.String,
  dispatchTaskId: Schema.String,
  id: Schema.String,
  messageContentBytes: Schema.BigInt,
  revision: Schema.BigInt,
  rootTaskId: Schema.String,
  state: Schema.String,
  terminalId: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});

export type RunRow = typeof runRowSchema.Type;

const decodeRunRow = Schema.decodeUnknownSync(runRowSchema);

const taskRowSchema = Schema.Struct({
  clientKey: Schema.String,
  createdAt: Schema.String,
  id: Schema.String,
  objective: Schema.String,
  revision: Schema.BigInt,
  runId: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});

export type TaskRow = typeof taskRowSchema.Type;

export const decodeTaskRow = Schema.decodeUnknownSync(taskRowSchema);

const taskDependencyRowSchema = Schema.Struct({
  dependencyTaskId: Schema.String,
  taskId: Schema.String,
});

export const decodeTaskDependencyRow = Schema.decodeUnknownSync(
  taskDependencyRowSchema,
);

const attemptRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  ordinal: Schema.BigInt,
  revision: Schema.BigInt,
  runId: Schema.String,
  state: Schema.String,
  taskId: Schema.String,
  updatedAt: Schema.String,
});

export type AttemptRow = typeof attemptRowSchema.Type;

const decodeAttemptRow = Schema.decodeUnknownSync(attemptRowSchema);

const dispatchRowSchema = Schema.Struct({
  attemptId: Schema.String,
  createdAt: Schema.String,
  failureCode: Schema.NullOr(Schema.String),
  failurePlatform: Schema.NullOr(Schema.String),
  id: Schema.String,
  revision: Schema.BigInt,
  runId: Schema.String,
  state: Schema.String,
  taskId: Schema.String,
  terminalId: Schema.String,
  updatedAt: Schema.String,
});

export type DispatchRow = typeof dispatchRowSchema.Type;

export const decodeDispatchRow = Schema.decodeUnknownSync(dispatchRowSchema);

const mailboxRowSchema = Schema.Struct({
  contentBytes: Schema.BigInt,
  createdAt: Schema.String,
  deliveryCount: Schema.BigInt,
  headSequence: Schema.BigInt,
  id: Schema.String,
  ownerId: Schema.String,
  ownerKind: Schema.String,
  revision: Schema.BigInt,
  runId: Schema.String,
  updatedAt: Schema.String,
});

export type MailboxRow = typeof mailboxRowSchema.Type;

export const decodeMailboxRow = Schema.decodeUnknownSync(mailboxRowSchema);

const questionRowSchema = Schema.Struct({
  answer: Schema.NullOr(Schema.String),
  askMessageId: Schema.String,
  attemptId: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  dispatchId: Schema.String,
  id: Schema.String,
  replyMessageId: Schema.NullOr(Schema.String),
  revision: Schema.BigInt,
  runId: Schema.String,
  state: Schema.String,
  subject: Schema.String,
  taskId: Schema.String,
  updatedAt: Schema.String,
});

export type QuestionRow = typeof questionRowSchema.Type;

export const decodeQuestionRow = Schema.decodeUnknownSync(questionRowSchema);

const deliveryRowSchema = Schema.Struct({
  acknowledgedAt: Schema.NullOr(Schema.String),
  acknowledgingActorId: Schema.NullOr(Schema.String),
  attemptCount: Schema.BigInt,
  body: Schema.String,
  createdAt: Schema.String,
  digest: Schema.String,
  firstDeliveredAt: Schema.NullOr(Schema.String),
  id: Schema.String,
  lastDeliveredAt: Schema.NullOr(Schema.String),
  mailboxId: Schema.String,
  messageCreatedAt: Schema.String,
  messageId: Schema.String,
  messageType: Schema.String,
  questionId: Schema.NullOr(Schema.String),
  recipientId: Schema.String,
  recipientKind: Schema.String,
  runId: Schema.String,
  senderActorId: Schema.String,
  senderKind: Schema.String,
  senderRunId: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  subject: Schema.String,
});

export type DeliveryRow = typeof deliveryRowSchema.Type;

export const decodeDeliveryRow = Schema.decodeUnknownSync(deliveryRowSchema);

export const readRunRow = (
  database: OrchestrationDatabase,
  runId: string,
): RunRow => {
  const row = statementWithBigInts(
    database,
    `SELECT run_id AS id, workspace_id AS workspaceId,
      terminal_id AS terminalId, root_task_id AS rootTaskId,
      dispatch_task_id AS dispatchTaskId,
      coordinator_actor_id AS coordinatorActorId,
      coordinator_epoch AS coordinatorEpoch, state, revision,
      message_content_bytes AS messageContentBytes,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_runs WHERE run_id = ?`,
  ).get(runId);
  if (row === undefined) {
    throw makeNodeRuntimeError("resource_not_found", "The Run was not found.");
  }
  return decodeRunRow(row);
};

export const readTaskRows = (
  database: OrchestrationDatabase,
  runId: string,
): readonly TaskRow[] =>
  statementWithBigInts(
    database,
    `SELECT task_id AS id, run_id AS runId, client_key AS clientKey,
      workspace_id AS workspaceId, objective, state, revision,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_tasks WHERE run_id = ? ORDER BY sequence`,
  )
    .all(runId)
    .map((row) => decodeTaskRow(row));

export const readAttemptRow = (
  database: OrchestrationDatabase,
  runId: string,
): AttemptRow => {
  const row = statementWithBigInts(
    database,
    `SELECT attempt_id AS id, run_id AS runId, task_id AS taskId,
      ordinal, state, revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_attempts WHERE run_id = ?`,
  ).get(runId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Run Attempt is missing.",
    );
  }
  return decodeAttemptRow(row);
};

export const readDispatchRow = (
  database: OrchestrationDatabase,
  runId: string,
): DispatchRow => {
  const row = statementWithBigInts(
    database,
    `SELECT dispatch_id AS id, run_id AS runId, task_id AS taskId,
      attempt_id AS attemptId, terminal_id AS terminalId, state,
      failure_code AS failureCode, failure_platform AS failurePlatform,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_dispatches WHERE run_id = ?`,
  ).get(runId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Run Dispatch is missing.",
    );
  }
  return decodeDispatchRow(row);
};

export const readMailboxRows = (
  database: OrchestrationDatabase,
  runId: string,
): readonly MailboxRow[] =>
  statementWithBigInts(
    database,
    `SELECT mailbox_id AS id, run_id AS runId, owner_kind AS ownerKind,
      owner_id AS ownerId, head_sequence AS headSequence,
      delivery_count AS deliveryCount, content_bytes AS contentBytes,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_mailboxes WHERE run_id = ? ORDER BY sequence`,
  )
    .all(runId)
    .map((row) => decodeMailboxRow(row));

export const readQuestionRow = (
  database: OrchestrationDatabase,
  runId: string,
): QuestionRow | undefined => {
  const row = statementWithBigInts(
    database,
    `SELECT question_id AS id, run_id AS runId, task_id AS taskId,
      attempt_id AS attemptId, dispatch_id AS dispatchId,
      ask_message_id AS askMessageId, reply_message_id AS replyMessageId,
      subject, body, answer, state, revision,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_questions WHERE run_id = ?
     ORDER BY sequence DESC LIMIT 1`,
  ).get(runId);
  return row === undefined ? undefined : decodeQuestionRow(row);
};

export const readDependencyTaskIdsByTask = (
  database: OrchestrationDatabase,
  runId: string,
): ReadonlyMap<string, readonly string[]> => {
  const rows = database
    .prepare(
      `SELECT d.task_id AS taskId, d.dependency_task_id AS dependencyTaskId
       FROM orchestration_task_dependencies d
       JOIN orchestration_tasks t
         ON t.run_id = d.run_id AND t.task_id = d.task_id
       WHERE d.run_id = ?
       ORDER BY t.sequence, d.position`,
    )
    .all(runId)
    .map((row) => decodeTaskDependencyRow(row));
  return rows.reduce<Map<string, string[]>>((grouped, row) => {
    const dependencyTaskIds = grouped.get(row.taskId) ?? [];
    dependencyTaskIds.push(row.dependencyTaskId);
    grouped.set(row.taskId, dependencyTaskIds);
    return grouped;
  }, new Map());
};

export const readMailboxById = (
  database: OrchestrationDatabase,
  mailboxId: string,
): MailboxRow => {
  const row = statementWithBigInts(
    database,
    `SELECT mailbox_id AS id, run_id AS runId, owner_kind AS ownerKind,
      owner_id AS ownerId, head_sequence AS headSequence,
      delivery_count AS deliveryCount, content_bytes AS contentBytes,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_mailboxes WHERE mailbox_id = ?`,
  ).get(mailboxId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The orchestration Mailbox was not found.",
    );
  }
  return decodeMailboxRow(row);
};
