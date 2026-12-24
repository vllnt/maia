import {
  ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
  ORCHESTRATION_SCHEMA_VERSION,
  type OrchestrationAggregate,
  orchestrationAggregateSchema,
  type OrchestrationDelivery,
  orchestrationDeliverySchema,
  type OrchestrationInboxCheckParameters,
  type OrchestrationMailbox,
  orchestrationMailboxSchema,
} from "@maiaos/protocol";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type AttemptRow,
  decodeDeliveryRow,
  decodeMailboxRow,
  type DeliveryRow,
  type DispatchRow,
  type MailboxRow,
  type QuestionRow,
  readAttemptRow,
  readDependencyTaskIdsByTask,
  readDispatchRow,
  readMailboxRows,
  readQuestionRow,
  readRunRow,
  readTaskRows,
  type RunRow,
  type TaskRow,
} from "./rows.js";
import { type OrchestrationDatabase, statementWithBigInts } from "./storage.js";

export const mailboxFromRow = (row: MailboxRow): OrchestrationMailbox =>
  orchestrationMailboxSchema.parse({
    contentBytes: row.contentBytes.toString(),
    createdAt: row.createdAt,
    deliveryCount: row.deliveryCount.toString(),
    headSequence: row.headSequence.toString(),
    id: row.id,
    owner: { id: row.ownerId, kind: row.ownerKind },
    revision: row.revision.toString(),
    runId: row.runId,
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    updatedAt: row.updatedAt,
  });

const attemptFromRow = (attempt: AttemptRow) => ({
  createdAt: attempt.createdAt,
  id: attempt.id,
  ordinal: Number(attempt.ordinal),
  revision: attempt.revision.toString(),
  runId: attempt.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: attempt.state,
  taskId: attempt.taskId,
  updatedAt: attempt.updatedAt,
});

export const dispatchFromRow = (dispatch: DispatchRow) => ({
  attemptId: dispatch.attemptId,
  createdAt: dispatch.createdAt,
  ...(dispatch.failureCode === null || dispatch.failurePlatform === null
    ? {}
    : {
        failure: {
          code: dispatch.failureCode,
          platform: dispatch.failurePlatform,
        },
      }),
  id: dispatch.id,
  revision: dispatch.revision.toString(),
  runId: dispatch.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: dispatch.state,
  taskId: dispatch.taskId,
  terminalId: dispatch.terminalId,
  updatedAt: dispatch.updatedAt,
});

const questionFromRow = (question: QuestionRow) => ({
  ...(question.answer === null ? {} : { answer: question.answer }),
  askMessageId: question.askMessageId,
  attemptId: question.attemptId,
  body: question.body,
  createdAt: question.createdAt,
  dispatchId: question.dispatchId,
  id: question.id,
  ...(question.replyMessageId === null
    ? {}
    : { replyMessageId: question.replyMessageId }),
  revision: question.revision.toString(),
  runId: question.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: question.state,
  subject: question.subject,
  taskId: question.taskId,
  updatedAt: question.updatedAt,
});

export const runFromRow = (run: RunRow) => ({
  coordinator: {
    actorId: run.coordinatorActorId,
    epoch: Number(run.coordinatorEpoch),
  },
  createdAt: run.createdAt,
  dispatchTaskId: run.dispatchTaskId,
  id: run.id,
  revision: run.revision.toString(),
  rootTaskId: run.rootTaskId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: run.state,
  terminalId: run.terminalId,
  updatedAt: run.updatedAt,
  workspaceId: run.workspaceId,
});

const taskFromRow = (
  task: TaskRow,
  dependencyTaskIdsByTask: ReadonlyMap<string, readonly string[]>,
) => ({
  clientKey: task.clientKey,
  createdAt: task.createdAt,
  dependencyTaskIds: dependencyTaskIdsByTask.get(task.id) ?? [],
  id: task.id,
  objective: task.objective,
  revision: task.revision.toString(),
  runId: task.runId,
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state: task.state,
  updatedAt: task.updatedAt,
  workspaceId: task.workspaceId,
});

const readOrchestrationAggregateUnchecked = (
  database: OrchestrationDatabase,
  runId: string,
): OrchestrationAggregate => {
  const question = readQuestionRow(database, runId);
  const dependencies = readDependencyTaskIdsByTask(database, runId);
  return orchestrationAggregateSchema.parse({
    attempt: attemptFromRow(readAttemptRow(database, runId)),
    dispatch: dispatchFromRow(readDispatchRow(database, runId)),
    mailboxes: readMailboxRows(database, runId).map(mailboxFromRow),
    ...(question === undefined ? {} : { question: questionFromRow(question) }),
    run: runFromRow(readRunRow(database, runId)),
    tasks: readTaskRows(database, runId).map((task) =>
      taskFromRow(task, dependencies),
    ),
  });
};

export const readOrchestrationAggregate = (
  database: OrchestrationDatabase,
  runId: string,
): OrchestrationAggregate => {
  try {
    return readOrchestrationAggregateUnchecked(database, runId);
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted orchestration Run is invalid.",
    );
  }
};

export const deliverySelect = `SELECT d.delivery_id AS id, d.mailbox_id AS mailboxId,
  d.mailbox_sequence AS sequence, d.state, d.attempt_count AS attemptCount,
  d.first_delivered_at AS firstDeliveredAt,
  d.last_delivered_at AS lastDeliveredAt,
  d.acknowledging_actor_id AS acknowledgingActorId,
  d.acknowledged_at AS acknowledgedAt, d.created_at AS createdAt,
  m.message_id AS messageId, m.run_id AS runId,
  m.sender_kind AS senderKind, m.sender_run_id AS senderRunId,
  m.sender_actor_id AS senderActorId,
  m.recipient_kind AS recipientKind, m.recipient_id AS recipientId,
  m.message_type AS messageType, m.subject, m.body,
  m.question_id AS questionId, m.content_digest AS digest,
  m.created_at AS messageCreatedAt
  FROM orchestration_deliveries d
  JOIN orchestration_messages m ON m.message_id = d.message_id`;

const deliveryMessageFromRow = (row: DeliveryRow) => ({
  body: row.body,
  createdAt: row.messageCreatedAt,
  digest: row.digest,
  id: row.messageId,
  ...(row.questionId === null ? {} : { questionId: row.questionId }),
  recipient: { id: row.recipientId, kind: row.recipientKind },
  runId: row.runId,
  schemaVersion: ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
  sender: {
    actorId: row.senderActorId,
    kind: row.senderKind,
    runId: row.senderRunId,
  },
  subject: row.subject,
  type: row.messageType,
});

export const deliveryFromRow = (row: DeliveryRow): OrchestrationDelivery =>
  orchestrationDeliverySchema.parse({
    ...(row.acknowledgedAt === null
      ? {}
      : { acknowledgedAt: row.acknowledgedAt }),
    ...(row.acknowledgingActorId === null
      ? {}
      : { acknowledgingActorId: row.acknowledgingActorId }),
    attemptCount: Number(row.attemptCount),
    createdAt: row.createdAt,
    ...(row.firstDeliveredAt === null
      ? {}
      : { firstDeliveredAt: row.firstDeliveredAt }),
    id: row.id,
    ...(row.lastDeliveredAt === null
      ? {}
      : { lastDeliveredAt: row.lastDeliveredAt }),
    mailboxId: row.mailboxId,
    message: deliveryMessageFromRow(row),
    sequence: row.sequence.toString(),
    state: row.state,
  });

export const readOrchestrationDelivery = (
  database: OrchestrationDatabase,
  deliveryId: string,
): OrchestrationDelivery => {
  try {
    const row = statementWithBigInts(
      database,
      `${deliverySelect} WHERE d.delivery_id = ?`,
    ).get(deliveryId);
    if (row === undefined) {
      throw makeNodeRuntimeError(
        "resource_not_found",
        "The Delivery was not found.",
      );
    }
    return deliveryFromRow(decodeDeliveryRow(row));
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted orchestration Delivery is invalid.",
    );
  }
};

export const readMailboxForOwner = (
  database: OrchestrationDatabase,
  runId: string,
  owner: OrchestrationInboxCheckParameters["owner"],
): MailboxRow => {
  const row = statementWithBigInts(
    database,
    `SELECT mailbox_id AS id, run_id AS runId, owner_kind AS ownerKind,
      owner_id AS ownerId, head_sequence AS headSequence,
      delivery_count AS deliveryCount, content_bytes AS contentBytes,
      revision, created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_mailboxes
     WHERE run_id = ? AND owner_kind = ? AND owner_id = ?`,
  ).get(runId, owner.kind, owner.id);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The scoped orchestration Mailbox was not found.",
    );
  }
  return decodeMailboxRow(row);
};
