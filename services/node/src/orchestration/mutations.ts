import type { DatabaseSync } from "node:sqlite";

import {
  MAX_ORCHESTRATION_QUESTIONS_PER_RUN,
  type OrchestrationDispatchSettleTerminalParameters,
  type OrchestrationDispatchSettleTerminalResult,
  orchestrationDispatchSettleTerminalResultSchema,
  type OrchestrationQuestionCancelParameters,
  type OrchestrationQuestionCancelResult,
  orchestrationQuestionCancelResultSchema,
  type OrchestrationQuestionOpenParameters,
  type OrchestrationQuestionOpenResult,
  orchestrationQuestionOpenResultSchema,
  type OrchestrationQuestionReplyParameters,
  type OrchestrationQuestionReplyResult,
  orchestrationQuestionReplyResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/codec.js";
import { makeNodeRuntimeError } from "../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/journal.js";
import { advanceSignedSqliteInteger } from "../storage/journal/sqlite-integer.js";

import {
  type ActiveLifecycleState,
  type QuestionLifecycleState,
  type TaskLifecycleState,
  transitionAttempt,
  transitionDispatch,
  transitionQuestion,
  transitionRun,
  transitionTask,
} from "./lifecycle.js";
import {
  type AttemptRow,
  commandBase,
  decodeQuestionRow,
  type DispatchRow,
  id,
  ORCHESTRATION_RUN_AGGREGATE_TYPE,
  persistOrchestrationPublication,
  prepareOrchestrationPublication,
  type QuestionRow,
  readAttemptRow,
  readCommandPointer,
  readOrchestrationAggregate,
  readOrchestrationDelivery,
  readTaskRows,
  requireCoordinator,
  requireDispatchScope,
  requireLocalCoordinatorActor,
  requireOneChange,
  requireTerminalAuthority,
  type RunRow,
  statementWithBigInts,
  type TaskRow,
} from "./storage.js";

const readQuestionById = (
  database: DatabaseSync,
  scope: {
    readonly dispatchId: string;
    readonly questionId: string;
    readonly runId: string;
  },
): QuestionRow => {
  const row = statementWithBigInts(
    database,
    `SELECT question_id AS id, run_id AS runId, task_id AS taskId,
      attempt_id AS attemptId, dispatch_id AS dispatchId,
      ask_message_id AS askMessageId, reply_message_id AS replyMessageId,
      subject, body, answer, state, revision,
      created_at AS createdAt, updated_at AS updatedAt
     FROM orchestration_questions
     WHERE question_id = ? AND run_id = ? AND dispatch_id = ?`,
  ).get(scope.questionId, scope.runId, scope.dispatchId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The scoped orchestration Question was not found.",
    );
  }
  return decodeQuestionRow(row);
};

type QuestionLifecycleUpdate = {
  readonly attempt: AttemptRow;
  readonly dispatch: DispatchRow;
  readonly event: { readonly type: "question.open" | "question.resume" };
  readonly recordedAt: string;
  readonly run: RunRow;
  readonly task: TaskRow;
};

type QuestionLifecycleRevisions = {
  readonly attempt: bigint;
  readonly dispatch: bigint;
  readonly run: bigint;
  readonly task: bigint;
};

const inspectQuestionLifecycleRevisions = (
  input: QuestionLifecycleUpdate,
): QuestionLifecycleRevisions => ({
  attempt: advanceSignedSqliteInteger(input.attempt.revision),
  dispatch: advanceSignedSqliteInteger(input.dispatch.revision),
  run: advanceSignedSqliteInteger(input.run.revision),
  task: advanceSignedSqliteInteger(input.task.revision),
});

const updateQuestionRunLifecycle = (
  database: DatabaseSync,
  input: QuestionLifecycleUpdate,
  nextRevision: bigint,
): void => {
  const nextRunState = transitionRun(
    input.run.state as ActiveLifecycleState,
    input.event,
  );
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_runs SET state = ?, revision = ?,
          updated_at = ? WHERE run_id = ? AND revision = ? AND state = ?`,
      )
      .run(
        nextRunState,
        nextRevision,
        input.recordedAt,
        input.run.id,
        input.run.revision,
        input.run.state,
      ),
    "The Run changed before its Question lifecycle transition.",
  );
};

const updateQuestionTaskLifecycle = (
  database: DatabaseSync,
  input: QuestionLifecycleUpdate,
  nextRevision: bigint,
): void => {
  const nextTaskState = transitionTask(
    input.task.state as TaskLifecycleState,
    input.event,
  );
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_tasks SET state = ?, revision = ?,
          updated_at = ? WHERE task_id = ? AND run_id = ?
          AND revision = ? AND state = ?`,
      )
      .run(
        nextTaskState,
        nextRevision,
        input.recordedAt,
        input.task.id,
        input.run.id,
        input.task.revision,
        input.task.state,
      ),
    "The Task changed before its Question lifecycle transition.",
  );
};

const updateQuestionAttemptLifecycle = (
  database: DatabaseSync,
  input: QuestionLifecycleUpdate,
  nextRevision: bigint,
): void => {
  const nextAttemptState = transitionAttempt(
    input.attempt.state as ActiveLifecycleState,
    input.event,
  );
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_attempts SET state = ?, revision = ?,
          updated_at = ? WHERE attempt_id = ? AND run_id = ?
          AND revision = ? AND state = ?`,
      )
      .run(
        nextAttemptState,
        nextRevision,
        input.recordedAt,
        input.attempt.id,
        input.run.id,
        input.attempt.revision,
        input.attempt.state,
      ),
    "The Attempt changed before its Question lifecycle transition.",
  );
};

const updateQuestionDispatchLifecycle = (
  database: DatabaseSync,
  input: QuestionLifecycleUpdate,
  nextRevision: bigint,
): void => {
  const nextDispatchState = transitionDispatch(
    input.dispatch.state as ActiveLifecycleState,
    input.event,
  );
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_dispatches SET state = ?, revision = ?,
          updated_at = ? WHERE dispatch_id = ? AND run_id = ?
          AND revision = ? AND state = ?`,
      )
      .run(
        nextDispatchState,
        nextRevision,
        input.recordedAt,
        input.dispatch.id,
        input.run.id,
        input.dispatch.revision,
        input.dispatch.state,
      ),
    "The Dispatch changed before its Question lifecycle transition.",
  );
};

const updateQuestionBoundLifecycles = (
  database: DatabaseSync,
  input: QuestionLifecycleUpdate,
  revisions: QuestionLifecycleRevisions,
): void => {
  updateQuestionRunLifecycle(database, input, revisions.run);
  updateQuestionTaskLifecycle(database, input, revisions.task);
  updateQuestionAttemptLifecycle(database, input, revisions.attempt);
  updateQuestionDispatchLifecycle(database, input, revisions.dispatch);
};

const readSelectedTaskRow = (
  database: DatabaseSync,
  dispatch: DispatchRow,
): TaskRow => {
  const task = readTaskRows(database, dispatch.runId).find(
    (candidate) => candidate.id === dispatch.taskId,
  );
  if (task === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Dispatch Task is missing from its Run.",
    );
  }
  return task;
};

type QuestionResultMethod =
  "run.question.cancel" | "run.question.open" | "run.question.reply";

const mutateValidatedAggregate = (
  database: DatabaseSync,
  runId: string,
  mutate: () => void,
): void => {
  readOrchestrationAggregate(database, runId);
  mutate();
  readOrchestrationAggregate(database, runId);
};

const questionResultFromCommand = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly method: QuestionResultMethod;
    readonly result: PersistedCommandResult;
  },
):
  | OrchestrationQuestionCancelResult
  | OrchestrationQuestionOpenResult
  | OrchestrationQuestionReplyResult => {
  const pointer = readCommandPointer(input.result);
  const value = {
    aggregate: readOrchestrationAggregate(database, pointer.runId),
    ...(pointer.deliveryId === undefined
      ? {}
      : { delivery: readOrchestrationDelivery(database, pointer.deliveryId) }),
    method: input.method,
    receipt: commandReceiptFromPersisted(input.commandId, input.result),
  };
  switch (input.method) {
    case "run.question.cancel":
      return orchestrationQuestionCancelResultSchema.parse(value);
    case "run.question.open":
      return orchestrationQuestionOpenResultSchema.parse(value);
    case "run.question.reply":
      return orchestrationQuestionReplyResultSchema.parse(value);
  }
};

type QuestionOpenInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationQuestionOpenParameters;
  readonly requestDigest: string;
};

type QuestionIdentity = {
  readonly deliveryId: string;
  readonly messageId: string;
  readonly questionId: string;
};

type OpenQuestionScope = {
  readonly attempt: AttemptRow;
  readonly dispatch: DispatchRow;
  readonly run: RunRow;
  readonly task: TaskRow;
};

const requireOpenQuestionScope = (
  database: DatabaseSync,
  parameters: OrchestrationQuestionOpenParameters,
): OpenQuestionScope => {
  const run = requireCoordinator(
    database,
    parameters.runId,
    parameters.coordinatorEpoch,
  );
  const dispatch = requireDispatchScope(database, {
    dispatchId: parameters.dispatchId,
    expectedDispatchRevision: parameters.expectedDispatchRevision,
    expectedRunRevision: parameters.expectedRunRevision,
    run,
  });
  return {
    attempt: readAttemptRow(database, run.id),
    dispatch,
    run,
    task: readSelectedTaskRow(database, dispatch),
  };
};

const requireQuestionQuota = (database: DatabaseSync, runId: string): void => {
  const row = statementWithBigInts(
    database,
    "SELECT count(*) AS value FROM orchestration_questions WHERE run_id = ?",
  ).get(runId);
  const count = Schema.decodeUnknownSync(
    Schema.Struct({ value: Schema.BigInt }),
  )(row).value;
  if (count >= BigInt(MAX_ORCHESTRATION_QUESTIONS_PER_RUN)) {
    throw makeNodeRuntimeError(
      "mailbox_saturated",
      "The Run Question quota is saturated.",
      true,
    );
  }
};

type OpenQuestionMutation = {
  readonly database: DatabaseSync;
  readonly identity: QuestionIdentity;
  readonly input: QuestionOpenInput;
  readonly recordedAt: string;
};

const insertOpenQuestion = (
  mutation: OpenQuestionMutation,
  scope: OpenQuestionScope,
): void => {
  mutation.database
    .prepare(
      `INSERT INTO orchestration_questions(
        question_id, run_id, task_id, attempt_id, dispatch_id,
        ask_message_id, ask_recipient_id, subject, body, state, revision,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?)`,
    )
    .run(
      mutation.identity.questionId,
      scope.run.id,
      scope.task.id,
      scope.attempt.id,
      scope.dispatch.id,
      mutation.identity.messageId,
      scope.run.id,
      mutation.input.parameters.subject,
      mutation.input.parameters.body,
      mutation.recordedAt,
      mutation.recordedAt,
    );
};

const mutateOpenQuestion = (mutation: OpenQuestionMutation): void => {
  const scope = requireOpenQuestionScope(
    mutation.database,
    mutation.input.parameters,
  );
  requireQuestionQuota(mutation.database, scope.run.id);
  const lifecycle = {
    ...scope,
    event: { type: "question.open" },
    recordedAt: mutation.recordedAt,
  } as const;
  const revisions = inspectQuestionLifecycleRevisions(lifecycle);
  const publication = prepareOrchestrationPublication(
    mutation.database,
    {
      body: mutation.input.parameters.body,
      deliveryId: mutation.identity.deliveryId,
      messageId: mutation.identity.messageId,
      owner: { id: scope.run.id, kind: "run" },
      questionId: mutation.identity.questionId,
      runId: scope.run.id,
      subject: mutation.input.parameters.subject,
      type: "question",
    },
    mutation.recordedAt,
  );
  updateQuestionBoundLifecycles(mutation.database, lifecycle, revisions);
  persistOrchestrationPublication(mutation.database, publication);
  insertOpenQuestion(mutation, scope);
};

const makeOpenQuestionCommand = (
  input: QuestionOpenInput,
  scope: OpenQuestionScope,
  identity: QuestionIdentity,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: scope.run.id,
    aggregateType: ORCHESTRATION_RUN_AGGREGATE_TYPE,
    commandId: input.parameters.commandId,
    eventPayload: {
      dispatchId: scope.dispatch.id,
      questionId: identity.questionId,
    },
    eventType: "question.opened",
    expectedRevision: scope.run.revision,
    method: "run.question.open",
    pointer: { deliveryId: identity.deliveryId, runId: scope.run.id },
    requestDigest: input.requestDigest,
  });

const commitOpenQuestion = (commit: {
  readonly database: DatabaseSync;
  readonly input: QuestionOpenInput;
  readonly recordedAt: string;
  readonly scope: OpenQuestionScope;
}): PersistedCommandResult => {
  const identity = {
    deliveryId: id("delivery"),
    messageId: id("message"),
    questionId: id("question"),
  };
  return commitCommandWithMutation({
    database: commit.database,
    input: makeOpenQuestionCommand(commit.input, commit.scope, identity),
    mutate: () => {
      mutateValidatedAggregate(commit.database, commit.scope.run.id, () => {
        mutateOpenQuestion({ ...commit, identity });
      });
    },
    recordedAt: commit.recordedAt,
  });
};

export const openOrchestrationQuestion = (
  database: DatabaseSync,
  input: QuestionOpenInput,
  recordedAt: string,
): OrchestrationQuestionOpenResult => {
  requireLocalCoordinatorActor(input.actorId);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "run.question.open",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return questionResultFromCommand(database, {
      commandId: input.parameters.commandId,
      method: "run.question.open",
      result: existing,
    }) as OrchestrationQuestionOpenResult;
  }
  const scope = requireOpenQuestionScope(database, input.parameters);
  const result = commitOpenQuestion({ database, input, recordedAt, scope });
  return questionResultFromCommand(database, {
    commandId: input.parameters.commandId,
    method: "run.question.open",
    result,
  }) as OrchestrationQuestionOpenResult;
};

const requireQuestionMutationScope = (
  database: DatabaseSync,
  parameters:
    | OrchestrationQuestionCancelParameters
    | OrchestrationQuestionReplyParameters,
) => {
  const run = requireCoordinator(
    database,
    parameters.runId,
    parameters.coordinatorEpoch,
  );
  const dispatch = requireDispatchScope(database, {
    dispatchId: parameters.dispatchId,
    expectedDispatchRevision: parameters.expectedDispatchRevision,
    expectedRunRevision: parameters.expectedRunRevision,
    run,
  });
  const question = readQuestionById(database, {
    dispatchId: dispatch.id,
    questionId: parameters.questionId,
    runId: run.id,
  });
  requireQuestionRevision(question, parameters.expectedQuestionRevision);
  const attempt = readAttemptRow(database, run.id);
  const task = readSelectedTaskRow(database, dispatch);
  requireQuestionCorrelation({ attempt, dispatch, question, task });
  return { attempt, dispatch, question, run, task } as const;
};

const requireQuestionRevision = (
  question: QuestionRow,
  expectedRevision: string,
): void => {
  if (question.revision !== BigInt(expectedRevision)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Question revision changed before the mutation.",
      true,
    );
  }
};

const requireQuestionCorrelation = (scope: {
  readonly attempt: AttemptRow;
  readonly dispatch: DispatchRow;
  readonly question: QuestionRow;
  readonly task: TaskRow;
}): void => {
  if (
    scope.question.taskId !== scope.task.id ||
    scope.question.attemptId !== scope.attempt.id ||
    scope.question.dispatchId !== scope.dispatch.id
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Question correlation does not match its Dispatch scope.",
    );
  }
};

type QuestionReplyInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationQuestionReplyParameters;
  readonly requestDigest: string;
};

type ReplyQuestionMutation = {
  readonly database: DatabaseSync;
  readonly deliveryId: string;
  readonly input: QuestionReplyInput;
  readonly messageId: string;
  readonly recordedAt: string;
};

const makeReplyQuestionCommand = (
  input: QuestionReplyInput,
  scope: ReturnType<typeof requireQuestionMutationScope>,
  deliveryId: string,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: scope.run.id,
    aggregateType: ORCHESTRATION_RUN_AGGREGATE_TYPE,
    commandId: input.parameters.commandId,
    eventPayload: {
      dispatchId: scope.dispatch.id,
      questionId: scope.question.id,
    },
    eventType: "question.answered",
    expectedRevision: scope.run.revision,
    method: "run.question.reply",
    pointer: { deliveryId, runId: scope.run.id },
    requestDigest: input.requestDigest,
  });

type QuestionRevisionPlan = {
  readonly nextRevision: bigint;
  readonly nextState: QuestionLifecycleState;
};

const updateQuestionReplySql = `UPDATE orchestration_questions SET state = ?,
  answer = ?, reply_message_id = ?, reply_message_type = 'reply',
  reply_recipient_kind = 'dispatch', reply_recipient_id = ?, revision = ?,
  updated_at = ? WHERE question_id = ? AND run_id = ? AND dispatch_id = ?
  AND revision = ? AND state = ?`;

const persistQuestionReply = (
  mutation: ReplyQuestionMutation,
  scope: ReturnType<typeof requireQuestionMutationScope>,
  plan: QuestionRevisionPlan,
): void => {
  requireOneChange(
    mutation.database
      .prepare(updateQuestionReplySql)
      .run(
        plan.nextState,
        mutation.input.parameters.answer,
        mutation.messageId,
        scope.dispatch.id,
        plan.nextRevision,
        mutation.recordedAt,
        scope.question.id,
        scope.run.id,
        scope.dispatch.id,
        scope.question.revision,
        scope.question.state,
      ),
    "The Question changed before its reply was committed.",
  );
};

const prepareQuestionReplyPublication = (
  mutation: ReplyQuestionMutation,
  scope: ReturnType<typeof requireQuestionMutationScope>,
) =>
  prepareOrchestrationPublication(
    mutation.database,
    {
      body: mutation.input.parameters.answer,
      deliveryId: mutation.deliveryId,
      messageId: mutation.messageId,
      owner: { id: scope.dispatch.id, kind: "dispatch" },
      questionId: scope.question.id,
      runId: scope.run.id,
      subject: "Question reply",
      type: "reply",
    },
    mutation.recordedAt,
  );

const mutateQuestionReply = (mutation: ReplyQuestionMutation): void => {
  const scope = requireQuestionMutationScope(
    mutation.database,
    mutation.input.parameters,
  );
  const plan = {
    nextRevision: advanceSignedSqliteInteger(scope.question.revision),
    nextState: transitionQuestion(
      scope.question.state as QuestionLifecycleState,
      { type: "reply" },
    ),
  };
  const lifecycle = {
    ...scope,
    event: { type: "question.resume" },
    recordedAt: mutation.recordedAt,
  } as const;
  const lifecycleRevisions = inspectQuestionLifecycleRevisions(lifecycle);
  const publication = prepareQuestionReplyPublication(mutation, scope);
  persistOrchestrationPublication(mutation.database, publication);
  persistQuestionReply(mutation, scope, plan);
  updateQuestionBoundLifecycles(
    mutation.database,
    lifecycle,
    lifecycleRevisions,
  );
};

const commitQuestionReply = (commit: {
  readonly database: DatabaseSync;
  readonly input: QuestionReplyInput;
  readonly recordedAt: string;
  readonly scope: ReturnType<typeof requireQuestionMutationScope>;
}): PersistedCommandResult => {
  const mutation = {
    database: commit.database,
    deliveryId: id("delivery"),
    input: commit.input,
    messageId: id("message"),
    recordedAt: commit.recordedAt,
  };
  return commitCommandWithMutation({
    database: commit.database,
    input: makeReplyQuestionCommand(
      commit.input,
      commit.scope,
      mutation.deliveryId,
    ),
    mutate: () => {
      mutateValidatedAggregate(commit.database, commit.scope.run.id, () => {
        mutateQuestionReply(mutation);
      });
    },
    recordedAt: commit.recordedAt,
  });
};

export const replyOrchestrationQuestion = (
  database: DatabaseSync,
  input: QuestionReplyInput,
  recordedAt: string,
): OrchestrationQuestionReplyResult => {
  requireLocalCoordinatorActor(input.actorId);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "run.question.reply",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return questionResultFromCommand(database, {
      commandId: input.parameters.commandId,
      method: "run.question.reply",
      result: existing,
    }) as OrchestrationQuestionReplyResult;
  }
  const scope = requireQuestionMutationScope(database, input.parameters);
  const result = commitQuestionReply({ database, input, recordedAt, scope });
  return questionResultFromCommand(database, {
    commandId: input.parameters.commandId,
    method: "run.question.reply",
    result,
  }) as OrchestrationQuestionReplyResult;
};

type QuestionCancelInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationQuestionCancelParameters;
  readonly requestDigest: string;
};

const makeCancelQuestionCommand = (
  input: QuestionCancelInput,
  scope: ReturnType<typeof requireQuestionMutationScope>,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: scope.run.id,
    aggregateType: ORCHESTRATION_RUN_AGGREGATE_TYPE,
    commandId: input.parameters.commandId,
    eventPayload: {
      dispatchId: scope.dispatch.id,
      questionId: scope.question.id,
    },
    eventType: "question.cancelled",
    expectedRevision: scope.run.revision,
    method: "run.question.cancel",
    pointer: { runId: scope.run.id },
    requestDigest: input.requestDigest,
  });

type CancelQuestionMutation = {
  readonly database: DatabaseSync;
  readonly input: QuestionCancelInput;
  readonly recordedAt: string;
};

const persistQuestionCancellation = (
  mutation: CancelQuestionMutation,
  scope: ReturnType<typeof requireQuestionMutationScope>,
  plan: QuestionRevisionPlan,
): void => {
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_questions SET state = ?,
          revision = ?, updated_at = ?
         WHERE question_id = ? AND run_id = ? AND dispatch_id = ?
           AND revision = ? AND state = ?`,
      )
      .run(
        plan.nextState,
        plan.nextRevision,
        mutation.recordedAt,
        scope.question.id,
        scope.run.id,
        scope.dispatch.id,
        scope.question.revision,
        scope.question.state,
      ),
    "The Question changed before cancellation was committed.",
  );
};

const mutateQuestionCancellation = (mutation: CancelQuestionMutation): void => {
  const scope = requireQuestionMutationScope(
    mutation.database,
    mutation.input.parameters,
  );
  const plan = {
    nextRevision: advanceSignedSqliteInteger(scope.question.revision),
    nextState: transitionQuestion(
      scope.question.state as QuestionLifecycleState,
      { type: "cancel" },
    ),
  };
  const lifecycle = {
    ...scope,
    event: { type: "question.resume" },
    recordedAt: mutation.recordedAt,
  } as const;
  const lifecycleRevisions = inspectQuestionLifecycleRevisions(lifecycle);
  persistQuestionCancellation(mutation, scope, plan);
  updateQuestionBoundLifecycles(
    mutation.database,
    lifecycle,
    lifecycleRevisions,
  );
};

const commitQuestionCancellation = (commit: {
  readonly database: DatabaseSync;
  readonly input: QuestionCancelInput;
  readonly recordedAt: string;
  readonly scope: ReturnType<typeof requireQuestionMutationScope>;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: commit.database,
    input: makeCancelQuestionCommand(commit.input, commit.scope),
    mutate: () => {
      mutateValidatedAggregate(commit.database, commit.scope.run.id, () => {
        mutateQuestionCancellation(commit);
      });
    },
    recordedAt: commit.recordedAt,
  });

const cancelQuestionResult = (
  database: DatabaseSync,
  input: QuestionCancelInput,
  result: PersistedCommandResult,
): OrchestrationQuestionCancelResult =>
  questionResultFromCommand(database, {
    commandId: input.parameters.commandId,
    method: "run.question.cancel",
    result,
  }) as OrchestrationQuestionCancelResult;

export const cancelOrchestrationQuestion = (
  database: DatabaseSync,
  input: QuestionCancelInput,
  recordedAt: string,
): OrchestrationQuestionCancelResult => {
  requireLocalCoordinatorActor(input.actorId);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "run.question.cancel",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return cancelQuestionResult(database, input, existing);
  }
  const scope = requireQuestionMutationScope(database, input.parameters);
  const result = commitQuestionCancellation({
    database,
    input,
    recordedAt,
    scope,
  });
  return cancelQuestionResult(database, input, result);
};

const dispatchSettlementResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): OrchestrationDispatchSettleTerminalResult => {
  const pointer = readCommandPointer(result);
  if (pointer.deliveryId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Dispatch settlement Delivery pointer is missing.",
    );
  }
  return orchestrationDispatchSettleTerminalResultSchema.parse({
    aggregate: readOrchestrationAggregate(database, pointer.runId),
    delivery: readOrchestrationDelivery(database, pointer.deliveryId),
    method: "run.dispatch.settle-terminal",
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

const requireTerminalFailure = (
  database: DatabaseSync,
  run: RunRow,
  dispatch: DispatchRow,
): { readonly code: string; readonly platform: string } => {
  if (dispatch.terminalId !== run.terminalId) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Dispatch Terminal does not match its Run.",
    );
  }
  const terminal = requireTerminalAuthority(
    database,
    run.workspaceId,
    dispatch.terminalId,
  );
  const exactTuple =
    (terminal.code === "terminal_containment_unsupported" &&
      (terminal.platform === "darwin" || terminal.platform === "linux")) ||
    (terminal.code === "platform_unsupported" &&
      (terminal.platform === "win32" || terminal.platform === "other"));
  if (!exactTuple) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The unavailable Terminal failure tuple is invalid.",
    );
  }
  return { code: terminal.code, platform: terminal.platform };
};

type DispatchSettlementInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationDispatchSettleTerminalParameters;
  readonly requestDigest: string;
};

type TerminalFailure = { readonly code: string; readonly platform: string };
type SettlementScope = {
  readonly dispatch: DispatchRow;
  readonly failure: TerminalFailure;
  readonly run: RunRow;
};

const requireSettlementScope = (
  database: DatabaseSync,
  parameters: OrchestrationDispatchSettleTerminalParameters,
): SettlementScope => {
  const run = requireCoordinator(
    database,
    parameters.runId,
    parameters.coordinatorEpoch,
  );
  const dispatch = requireDispatchScope(database, {
    dispatchId: parameters.dispatchId,
    expectedDispatchRevision: parameters.expectedDispatchRevision,
    expectedRunRevision: parameters.expectedRunRevision,
    run,
  });
  if (run.state !== "active" || dispatch.state !== "active") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Dispatch must be active and have no open Question to settle.",
      true,
    );
  }
  return {
    dispatch,
    failure: requireTerminalFailure(database, run, dispatch),
    run,
  };
};

type SettlementMutation = {
  readonly database: DatabaseSync;
  readonly deliveryId: string;
  readonly input: DispatchSettlementInput;
  readonly recordedAt: string;
};

type SettlementRecordUpdate<TRow> = {
  readonly nextRevision: bigint;
  readonly nextState: string;
  readonly row: TRow;
};

type SettlementPlan = {
  readonly attempt: SettlementRecordUpdate<AttemptRow>;
  readonly dispatch: SettlementRecordUpdate<DispatchRow>;
  readonly run: SettlementRecordUpdate<RunRow>;
  readonly tasks: readonly SettlementRecordUpdate<TaskRow>[];
};

const settlementRecordUpdate = <TRow extends { readonly revision: bigint }>(
  row: TRow,
  nextState: string,
): SettlementRecordUpdate<TRow> => ({
  nextRevision: advanceSignedSqliteInteger(row.revision),
  nextState,
  row,
});

const failedAttemptUpdate = (
  row: AttemptRow,
): SettlementRecordUpdate<AttemptRow> =>
  settlementRecordUpdate(
    row,
    transitionAttempt(row.state as ActiveLifecycleState, { type: "fail" }),
  );

const failedDispatchUpdate = (
  row: DispatchRow,
): SettlementRecordUpdate<DispatchRow> =>
  settlementRecordUpdate(
    row,
    transitionDispatch(row.state as ActiveLifecycleState, { type: "fail" }),
  );

const failedRunUpdate = (row: RunRow): SettlementRecordUpdate<RunRow> =>
  settlementRecordUpdate(
    row,
    transitionRun(row.state as ActiveLifecycleState, { type: "fail" }),
  );

const failedTaskUpdate = (row: TaskRow): SettlementRecordUpdate<TaskRow> =>
  settlementRecordUpdate(
    row,
    transitionTask(row.state as TaskLifecycleState, { type: "fail" }),
  );

const inspectSettlementPlan = (
  database: DatabaseSync,
  scope: SettlementScope,
): SettlementPlan => {
  const attempt = readAttemptRow(database, scope.run.id);
  const tasks = readTaskRows(database, scope.run.id);
  return {
    attempt: failedAttemptUpdate(attempt),
    dispatch: failedDispatchUpdate(scope.dispatch),
    run: failedRunUpdate(scope.run),
    tasks: tasks.map(failedTaskUpdate),
  };
};

const settleTaskRecords = (
  mutation: SettlementMutation,
  run: RunRow,
  updates: SettlementPlan["tasks"],
): void => {
  updates.forEach((update) => {
    requireOneChange(
      mutation.database
        .prepare(
          `UPDATE orchestration_tasks SET state = ?, revision = ?,
            updated_at = ? WHERE task_id = ? AND run_id = ?
            AND revision = ? AND state = ?`,
        )
        .run(
          update.nextState,
          update.nextRevision,
          mutation.recordedAt,
          update.row.id,
          run.id,
          update.row.revision,
          update.row.state,
        ),
      "A Task changed before Dispatch settlement.",
    );
  });
};

const settleAttemptRecord = (
  mutation: SettlementMutation,
  run: RunRow,
  update: SettlementPlan["attempt"],
): void => {
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_attempts SET state = ?, revision = ?,
          updated_at = ? WHERE attempt_id = ? AND run_id = ?
          AND revision = ? AND state = ?`,
      )
      .run(
        update.nextState,
        update.nextRevision,
        mutation.recordedAt,
        update.row.id,
        run.id,
        update.row.revision,
        update.row.state,
      ),
    "The Attempt changed before Dispatch settlement.",
  );
};

const settleDispatchRecord = (
  mutation: SettlementMutation,
  scope: SettlementScope,
  update: SettlementPlan["dispatch"],
): void => {
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_dispatches SET state = ?, failure_code = ?,
          failure_platform = ?, revision = ?, updated_at = ?
         WHERE dispatch_id = ? AND run_id = ? AND revision = ? AND state = ?`,
      )
      .run(
        update.nextState,
        scope.failure.code,
        scope.failure.platform,
        update.nextRevision,
        mutation.recordedAt,
        scope.dispatch.id,
        scope.run.id,
        scope.dispatch.revision,
        scope.dispatch.state,
      ),
    "The Dispatch changed before terminal settlement.",
  );
};

const settleRunRecord = (
  mutation: SettlementMutation,
  update: SettlementPlan["run"],
): void => {
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_runs SET state = ?, revision = ?,
          updated_at = ? WHERE run_id = ? AND revision = ? AND state = ?`,
      )
      .run(
        update.nextState,
        update.nextRevision,
        mutation.recordedAt,
        update.row.id,
        update.row.revision,
        update.row.state,
      ),
    "The Run changed before Dispatch settlement.",
  );
};

const mutateDispatchSettlement = (mutation: SettlementMutation): void => {
  const scope = requireSettlementScope(
    mutation.database,
    mutation.input.parameters,
  );
  const plan = inspectSettlementPlan(mutation.database, scope);
  const publication = prepareOrchestrationPublication(
    mutation.database,
    {
      body: JSON.stringify(scope.failure),
      deliveryId: mutation.deliveryId,
      owner: { id: scope.run.id, kind: "run" },
      runId: scope.run.id,
      subject: "Dispatch settled unavailable",
      type: "dispatch-settled",
    },
    mutation.recordedAt,
  );
  settleTaskRecords(mutation, scope.run, plan.tasks);
  settleAttemptRecord(mutation, scope.run, plan.attempt);
  settleDispatchRecord(mutation, scope, plan.dispatch);
  settleRunRecord(mutation, plan.run);
  persistOrchestrationPublication(mutation.database, publication);
};

const makeDispatchSettlementCommand = (
  input: DispatchSettlementInput,
  scope: SettlementScope,
  deliveryId: string,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: scope.run.id,
    aggregateType: ORCHESTRATION_RUN_AGGREGATE_TYPE,
    commandId: input.parameters.commandId,
    eventPayload: { dispatchId: scope.dispatch.id, failure: scope.failure },
    eventType: "dispatch.settled",
    expectedRevision: scope.run.revision,
    method: "run.dispatch.settle-terminal",
    pointer: { deliveryId, runId: scope.run.id },
    requestDigest: input.requestDigest,
  });

const commitDispatchSettlement = (commit: {
  readonly database: DatabaseSync;
  readonly input: DispatchSettlementInput;
  readonly recordedAt: string;
  readonly scope: SettlementScope;
}): PersistedCommandResult => {
  const mutation = {
    database: commit.database,
    deliveryId: id("delivery"),
    input: commit.input,
    recordedAt: commit.recordedAt,
  };
  return commitCommandWithMutation({
    database: commit.database,
    input: makeDispatchSettlementCommand(
      commit.input,
      commit.scope,
      mutation.deliveryId,
    ),
    mutate: () => {
      mutateValidatedAggregate(commit.database, commit.scope.run.id, () => {
        mutateDispatchSettlement(mutation);
      });
    },
    recordedAt: commit.recordedAt,
  });
};

const dispatchSettlementResult = (
  database: DatabaseSync,
  input: DispatchSettlementInput,
  result: PersistedCommandResult,
): OrchestrationDispatchSettleTerminalResult =>
  dispatchSettlementResultFromCommand(
    database,
    input.parameters.commandId,
    result,
  );

export const settleOrchestrationDispatchTerminal = (
  database: DatabaseSync,
  input: DispatchSettlementInput,
  recordedAt: string,
): OrchestrationDispatchSettleTerminalResult => {
  requireLocalCoordinatorActor(input.actorId);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "run.dispatch.settle-terminal",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return dispatchSettlementResult(database, input, existing);
  }
  const scope = requireSettlementScope(database, input.parameters);
  const result = commitDispatchSettlement({
    database,
    input,
    recordedAt,
    scope,
  });
  return dispatchSettlementResult(database, input, result);
};
