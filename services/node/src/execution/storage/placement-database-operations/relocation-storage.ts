import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import { LOCAL_HOST_PROFILE_ID } from "@maiaos/protocol";
import {
  EXECUTION_RELOCATION_SCHEMA_VERSION,
  type ExecutionRelocationApplyParameters,
  executionRelocationApplyParametersSchema,
  type ExecutionRelocationApplyResult,
  executionRelocationApplyResultSchema,
  type ExecutionRelocationBlocker,
  type ExecutionRelocationCheckpoint,
  executionRelocationCheckpointSchema,
  type ExecutionRelocationOperation,
  executionRelocationOperationSchema,
  type ExecutionRelocationPlanParameters,
  executionRelocationPlanParametersSchema,
  type ExecutionRelocationPlanResult,
  executionRelocationPlanResultSchema,
  type ExecutionRelocationReconcileParameters,
  executionRelocationReconcileParametersSchema,
  type ExecutionRelocationReconcileResult,
  executionRelocationReconcileResultSchema,
  type ExecutionRelocationShowParameters,
  executionRelocationShowParametersSchema,
  type ExecutionRelocationShowResult,
  executionRelocationShowResultSchema,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";

import {
  advanceSessionPlacementFence,
  readSessionPlacement,
} from "./placement-storage.js";

const ACTOR_ID = "actor_local_user";
const APPLY_METHOD = "execution.relocation.apply";
const RECONCILE_METHOD = "execution.relocation.reconcile";
const INSERT_RELOCATION_SQL = `INSERT INTO execution_relocation_operations(
  relocation_id, command_id, session_id, workspace_id, source_instance_id,
  target_instance_id, target_profile_id, plan_id, plan_digest,
  expected_session_revision, expected_placement_revision,
  expected_fencing_epoch, checkpoint_id, phase, state, cleanup_state,
  failure_reason, revision, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, 'prepared',
  'prepared', 'pending', NULL, 1, ?, ?)`;
const SETTLE_RELOCATION_SQL = `UPDATE execution_relocation_operations
  SET target_instance_id = ?, checkpoint_id = ?, phase = 'completed',
  state = 'succeeded', cleanup_state = 'clean', revision = revision + 1,
  updated_at = ?
  WHERE relocation_id = ? AND state IN ('prepared', 'dispatching')`;
const INSERT_CHECKPOINT_SQL = `INSERT INTO execution_relocation_checkpoints(
  checkpoint_id, relocation_id, source_instance_id, target_instance_id,
  workspace_id, source_revision, content_digest, byte_length, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const newId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const sha256Digest = (value: unknown): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;

export const executionRelocationPlanRequestDigest = (
  parameters: ExecutionRelocationPlanParameters,
): string =>
  createHash("sha256")
    .update(JSON.stringify(["execution.relocation.plan", parameters.sessionId]))
    .digest("hex");

export const executionRelocationApplyRequestDigest = (
  parameters: ExecutionRelocationApplyParameters,
): string =>
  createHash("sha256")
    .update(JSON.stringify([APPLY_METHOD, parameters]))
    .digest("hex");

export const executionRelocationReconcileRequestDigest = (
  parameters: ExecutionRelocationReconcileParameters,
): string =>
  createHash("sha256")
    .update(JSON.stringify([RECONCILE_METHOD, parameters]))
    .digest("hex");

const sessionRowSchema = Schema.Struct({
  revision: Schema.BigInt,
  state: Schema.String,
  workspaceId: Schema.String,
});
const decodeSessionRow = Schema.decodeUnknownSync(sessionRowSchema);

const checkoutRowSchema = Schema.Struct({
  dirty: Schema.BigInt,
  headRevision: Schema.String,
});
const decodeCheckoutRow = Schema.decodeUnknownSync(checkoutRowSchema);

const countRowSchema = Schema.Struct({ count: Schema.BigInt });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);

const operationRowSchema = Schema.Struct({
  checkpointId: Schema.NullOr(Schema.String),
  cleanup: Schema.String,
  commandId: Schema.String,
  failure: Schema.NullOr(Schema.String),
  fencingEpoch: Schema.NullOr(Schema.BigInt),
  id: Schema.String,
  phase: Schema.String,
  placementRevision: Schema.NullOr(Schema.BigInt),
  revision: Schema.BigInt,
  sessionId: Schema.String,
  sourceInstanceId: Schema.String,
  state: Schema.String,
  targetInstanceId: Schema.NullOr(Schema.String),
  workspaceId: Schema.String,
});
const decodeOperationRow = Schema.decodeUnknownSync(operationRowSchema);

const readSession = (database: DatabaseSync, sessionId: string) => {
  const row = statementWithBigInts(
    database,
    `SELECT workspace_id AS workspaceId, revision, state
     FROM sessions WHERE session_id = ?`,
  ).get(sessionId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The relocation Session was not found.",
    );
  }
  return decodeSessionRow(row);
};

const readPrimaryCheckout = (database: DatabaseSync, workspaceId: string) => {
  const row = statementWithBigInts(
    database,
    `SELECT dirty, head_revision AS headRevision FROM workspace_checkouts
     WHERE workspace_id = ? AND role = 'primary'`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The relocation workspace has no primary checkout.",
    );
  }
  return decodeCheckoutRow(row);
};

const activeTurnCount = (database: DatabaseSync, sessionId: string): bigint => {
  const row = statementWithBigInts(
    database,
    `SELECT count(*) AS count FROM session_turns
     WHERE session_id = ? AND state NOT IN (
       'completed', 'failed', 'interrupted', 'outcome-unknown'
     )`,
  ).get(sessionId);
  return row === undefined ? 0n : decodeCountRow(row).count;
};

const requireSessionRevision = (
  session: ReturnType<typeof readSession>,
  expectedSessionRevision: string,
): void => {
  if (session.revision.toString() === expectedSessionRevision) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session revision changed before relocation planning.",
    true,
  );
};

const runtimeBound = (database: DatabaseSync, sessionId: string): boolean => {
  const activation = statementWithBigInts(
    database,
    `SELECT count(*) AS count FROM session_runtime_activations
     WHERE session_id = ? AND status IN (
       'queued', 'launching', 'recovering', 'ready'
     )`,
  ).get(sessionId);
  return (
    (activation === undefined ? 0n : decodeCountRow(activation).count) > 0n
  );
};

const collectBlockers = (
  database: DatabaseSync,
  parameters: ExecutionRelocationPlanParameters,
): ExecutionRelocationBlocker[] => {
  const blockers: ExecutionRelocationBlocker[] = [];
  if (parameters.targetProfileId !== LOCAL_HOST_PROFILE_ID)
    blockers.push("target_profile_unsupported");
  const session = readSession(database, parameters.sessionId);
  requireSessionRevision(session, parameters.expectedSessionRevision);
  if (session.state !== "idle") blockers.push("session_not_idle");
  if (runtimeBound(database, parameters.sessionId))
    blockers.push("runtime_bound");
  if (activeTurnCount(database, parameters.sessionId) > 0n)
    blockers.push("turn_active");
  const placement = readSessionPlacement(database, parameters.sessionId);
  if (placement === undefined) blockers.push("source_placement_missing");
  else if (
    placement.revision !== parameters.expectedPlacementRevision ||
    placement.fencingEpoch !== parameters.expectedFencingEpoch
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session placement fence changed before relocation planning.",
      true,
    );
  }
  const checkout = readPrimaryCheckout(database, session.workspaceId);
  if (checkout.dirty === 1n) blockers.push("source_dirty");
  return blockers;
};

const planMaterial = (input: {
  readonly blockers: readonly ExecutionRelocationBlocker[];
  readonly parameters: ExecutionRelocationPlanParameters;
  readonly sourceInstanceId: string;
  readonly workspaceId: string;
}) => ({
  blockers: input.blockers,
  expectedFencingEpoch: input.parameters.expectedFencingEpoch,
  expectedPlacementRevision: input.parameters.expectedPlacementRevision,
  expectedSessionRevision: input.parameters.expectedSessionRevision,
  sessionId: input.parameters.sessionId,
  sourceInstanceId: input.sourceInstanceId,
  targetProfileId: input.parameters.targetProfileId,
  workspaceId: input.workspaceId,
});

export const planExecutionRelocation = (
  database: DatabaseSync,
  rawParameters: ExecutionRelocationPlanParameters,
): ExecutionRelocationPlanResult => {
  const parameters =
    executionRelocationPlanParametersSchema.parse(rawParameters);
  const session = readSession(database, parameters.sessionId);
  const placement = readSessionPlacement(database, parameters.sessionId);
  const blockers = collectBlockers(database, parameters);
  const sourceInstanceId = placement?.instanceId ?? "exec_missing";
  const material = planMaterial({
    blockers,
    parameters,
    sourceInstanceId,
    workspaceId: session.workspaceId,
  });
  const digest = sha256Digest(material);
  return executionRelocationPlanResultSchema.parse({
    method: "execution.relocation.plan",
    plan: {
      ...material,
      digest,
      eligible: blockers.length === 0,
      id: `plan_relocation_${digest.slice(-24)}`,
    },
  });
};

const operationCommon = (row: typeof operationRowSchema.Type) => ({
  commandId: row.commandId,
  id: row.id,
  revision: row.revision.toString(),
  schemaVersion: EXECUTION_RELOCATION_SCHEMA_VERSION,
  sessionId: row.sessionId,
  sourceInstanceId: row.sourceInstanceId,
  workspaceId: row.workspaceId,
});

const toPublicOperation = (
  row: typeof operationRowSchema.Type,
): ExecutionRelocationOperation => {
  const common = operationCommon(row);
  if (row.state === "succeeded")
    return executionRelocationOperationSchema.parse({
      ...common,
      checkpointId: row.checkpointId,
      cleanup: "clean",
      fencingEpoch: row.fencingEpoch?.toString(),
      phase: row.phase,
      placementRevision: row.placementRevision?.toString(),
      state: "succeeded",
      targetInstanceId: row.targetInstanceId,
    });
  if (row.state === "failed")
    return executionRelocationOperationSchema.parse({
      ...common,
      cleanup: "clean",
      failure: row.failure,
      phase: "failed",
      state: "failed",
    });
  const pending =
    row.state === "outcome_unknown"
      ? { cleanup: "unknown", phase: "outcome_unknown", state: row.state }
      : { cleanup: "pending", phase: row.phase, state: row.state };
  return executionRelocationOperationSchema.parse({ ...common, ...pending });
};

const readOperation = (
  database: DatabaseSync,
  relocationId: string,
): ExecutionRelocationOperation => {
  const row = statementWithBigInts(
    database,
    `SELECT relocation_id AS id, command_id AS commandId, session_id AS sessionId,
     workspace_id AS workspaceId, source_instance_id AS sourceInstanceId,
     target_instance_id AS targetInstanceId, checkpoint_id AS checkpointId,
     phase, state, cleanup_state AS cleanup, failure_reason AS failure,
     revision, expected_fencing_epoch AS fencingEpoch,
     expected_placement_revision AS placementRevision
     FROM execution_relocation_operations WHERE relocation_id = ?`,
  ).get(relocationId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The relocation operation was not found.",
    );
  }
  return toPublicOperation(decodeOperationRow(row));
};

const readCheckpoint = (
  database: DatabaseSync,
  checkpointId: string,
): ExecutionRelocationCheckpoint => {
  const row = database
    .prepare(
      `SELECT checkpoint_id AS id, source_instance_id AS sourceInstanceId,
       target_instance_id AS targetInstanceId, workspace_id AS workspaceId,
       source_revision AS sourceRevision, content_digest AS contentDigest,
       byte_length AS byteLength, created_at AS createdAt
       FROM execution_relocation_checkpoints WHERE checkpoint_id = ?`,
    )
    .get(checkpointId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The relocation checkpoint was not found.",
    );
  }
  return executionRelocationCheckpointSchema.parse({
    ...row,
    kind: "local-identity",
    schemaVersion: EXECUTION_RELOCATION_SCHEMA_VERSION,
  });
};

const requireCurrentPlan = (
  database: DatabaseSync,
  parameters: ExecutionRelocationApplyParameters,
): ExecutionRelocationPlanResult["plan"] => {
  const planned = planExecutionRelocation(database, {
    expectedFencingEpoch: parameters.expectedFencingEpoch,
    expectedPlacementRevision: parameters.expectedPlacementRevision,
    expectedSessionRevision: parameters.expectedSessionRevision,
    sessionId: parameters.sessionId,
    targetProfileId: LOCAL_HOST_PROFILE_ID,
  }).plan;
  if (
    planned.eligible &&
    planned.id === parameters.planId &&
    planned.digest === parameters.planDigest
  )
    return planned;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The relocation plan is blocked or changed.",
    true,
  );
};

const insertPreparedRelocation = (input: {
  readonly database: DatabaseSync;
  readonly parameters: ExecutionRelocationApplyParameters;
  readonly plan: ExecutionRelocationPlanResult["plan"];
  readonly recordedAt: string;
  readonly relocationId: string;
}): void => {
  input.database
    .prepare(INSERT_RELOCATION_SQL)
    .run(
      input.relocationId,
      input.parameters.commandId,
      input.parameters.sessionId,
      input.plan.workspaceId,
      input.plan.sourceInstanceId,
      input.plan.targetProfileId,
      input.parameters.planId,
      input.parameters.planDigest,
      BigInt(input.parameters.expectedSessionRevision),
      BigInt(input.parameters.expectedPlacementRevision),
      BigInt(input.parameters.expectedFencingEpoch),
      input.recordedAt,
      input.recordedAt,
    );
};

const settleSucceeded = (input: {
  readonly checkpointId: string;
  readonly database: DatabaseSync;
  readonly fencingEpoch: string;
  readonly placementRevision: string;
  readonly recordedAt: string;
  readonly relocationId: string;
  readonly targetInstanceId: string;
}): void => {
  const result = input.database
    .prepare(SETTLE_RELOCATION_SQL)
    .run(
      input.targetInstanceId,
      input.checkpointId,
      input.recordedAt,
      input.relocationId,
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The relocation operation changed before settlement.",
      true,
    );
  }
};

const checkpointMaterial = (input: {
  readonly headRevision: string;
  readonly sourceInstanceId: string;
  readonly targetInstanceId: string;
  readonly workspaceId: string;
}) => ({
  kind: "local-identity" as const,
  sourceInstanceId: input.sourceInstanceId,
  sourceRevision: input.headRevision,
  targetInstanceId: input.targetInstanceId,
  workspaceId: input.workspaceId,
});

const persistCheckpoint = (input: {
  readonly database: DatabaseSync;
  readonly headRevision: string;
  readonly recordedAt: string;
  readonly relocationId: string;
  readonly sourceInstanceId: string;
  readonly targetInstanceId: string;
  readonly workspaceId: string;
}): ExecutionRelocationCheckpoint => {
  const material = checkpointMaterial(input);
  const body = Buffer.from(JSON.stringify(material), "utf8");
  const checkpointId = newId("checkpoint");
  input.database
    .prepare(INSERT_CHECKPOINT_SQL)
    .run(
      checkpointId,
      input.relocationId,
      input.sourceInstanceId,
      input.targetInstanceId,
      input.workspaceId,
      input.headRevision,
      sha256Digest(material),
      body.byteLength,
      input.recordedAt,
    );
  return readCheckpoint(input.database, checkpointId);
};

const writeIdentityCheckpoint = (input: {
  readonly database: DatabaseSync;
  readonly plan: ExecutionRelocationPlanResult["plan"];
  readonly recordedAt: string;
  readonly relocationId: string;
}) => {
  const checkout = readPrimaryCheckout(input.database, input.plan.workspaceId);
  const targetInstanceId = input.plan.sourceInstanceId;
  return {
    checkpoint: persistCheckpoint({
      database: input.database,
      headRevision: checkout.headRevision,
      recordedAt: input.recordedAt,
      relocationId: input.relocationId,
      sourceInstanceId: input.plan.sourceInstanceId,
      targetInstanceId,
      workspaceId: input.plan.workspaceId,
    }),
    targetInstanceId,
  };
};

const applyCutover = (input: {
  readonly database: DatabaseSync;
  readonly parameters: ExecutionRelocationApplyParameters;
  readonly plan: ExecutionRelocationPlanResult["plan"];
  readonly recordedAt: string;
  readonly relocationId: string;
}): void => {
  const { checkpoint, targetInstanceId } = writeIdentityCheckpoint({
    database: input.database,
    plan: input.plan,
    recordedAt: input.recordedAt,
    relocationId: input.relocationId,
  });
  const placement = advanceSessionPlacementFence(input.database, {
    expectedFencingEpoch: input.parameters.expectedFencingEpoch,
    expectedRevision: input.parameters.expectedPlacementRevision,
    recordedAt: input.recordedAt,
    sessionId: input.parameters.sessionId,
  });
  settleSucceeded({
    checkpointId: checkpoint.id,
    database: input.database,
    fencingEpoch: placement.fencingEpoch,
    placementRevision: placement.revision,
    recordedAt: input.recordedAt,
    relocationId: input.relocationId,
    targetInstanceId,
  });
};

const applyResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionRelocationApplyResult => {
  const payload = Schema.decodeUnknownSync(
    Schema.Struct({ relocationId: Schema.String }),
  )(JSON.parse(result.resultJson));
  const operation = readOperation(database, payload.relocationId);
  return executionRelocationApplyResultSchema.parse({
    ...(operation.state === "succeeded" && operation.checkpointId !== undefined
      ? { checkpoint: readCheckpoint(database, operation.checkpointId) }
      : {}),
    delivery: result.duplicate ? "duplicate" : "new",
    method: APPLY_METHOD,
    operation,
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

const applyCommandInput = (
  parameters: ExecutionRelocationApplyParameters,
  requestDigest: string,
  relocationId: string,
) => ({
  actorId: ACTOR_ID,
  aggregateId: parameters.sessionId,
  aggregateType: "session" as const,
  commandId: parameters.commandId,
  eventPayloadJson: JSON.stringify({ relocationId }),
  eventType: "execution.relocation.prepared",
  expectedRevision: BigInt(parameters.expectedSessionRevision),
  method: APPLY_METHOD,
  requestDigest,
  resultJson: JSON.stringify({ relocationId }),
  targetId: parameters.sessionId,
  targetType: "session" as const,
});

const mutateAppliedRelocation = (input: {
  readonly database: DatabaseSync;
  readonly parameters: ExecutionRelocationApplyParameters;
  readonly plan: ExecutionRelocationPlanResult["plan"];
  readonly recordedAt: string;
  readonly relocationId: string;
}): void => {
  insertPreparedRelocation(input);
  applyCutover(input);
};

const persistNewApply = (
  database: DatabaseSync,
  input: {
    readonly parameters: ExecutionRelocationApplyParameters;
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
  parameters: ExecutionRelocationApplyParameters,
): PersistedCommandResult => {
  const plan = requireCurrentPlan(database, parameters);
  const relocationId = newId("relocation");
  return commitCommandWithReceiptMutation({
    database,
    input: applyCommandInput(parameters, input.requestDigest, relocationId),
    mutateAfterReceipt: () => {
      mutateAppliedRelocation({
        database,
        parameters,
        plan,
        recordedAt: input.recordedAt,
        relocationId,
      });
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
};

export const applyExecutionRelocation = (
  database: DatabaseSync,
  input: {
    readonly parameters: ExecutionRelocationApplyParameters;
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
): ExecutionRelocationApplyResult => {
  const parameters = executionRelocationApplyParametersSchema.parse(
    input.parameters,
  );
  const existing = findPersistedCommand(database, {
    actorId: ACTOR_ID,
    commandId: parameters.commandId,
    method: APPLY_METHOD,
    requestDigest: input.requestDigest,
  });
  return applyResultFromCommand(
    database,
    parameters.commandId,
    existing ?? persistNewApply(database, input, parameters),
  );
};

export const showExecutionRelocation = (
  database: DatabaseSync,
  rawParameters: ExecutionRelocationShowParameters,
): ExecutionRelocationShowResult => {
  const parameters =
    executionRelocationShowParametersSchema.parse(rawParameters);
  const operation = readOperation(database, parameters.relocationId);
  return executionRelocationShowResultSchema.parse({
    ...(operation.state === "succeeded" && "checkpointId" in operation
      ? { checkpoint: readCheckpoint(database, operation.checkpointId) }
      : {}),
    method: "execution.relocation.show",
    operation,
  });
};

const markUnknownRelocation = (
  database: DatabaseSync,
  recordedAt: string,
  row: unknown,
): void => {
  const relocationId = Schema.decodeUnknownSync(
    Schema.Struct({ relocationId: Schema.String }),
  )(row).relocationId;
  database
    .prepare(
      `UPDATE execution_relocation_operations
       SET state = 'outcome_unknown', phase = 'outcome_unknown',
       cleanup_state = 'unknown', revision = revision + 1, updated_at = ?
       WHERE relocation_id = ? AND state IN ('prepared', 'dispatching')`,
    )
    .run(recordedAt, relocationId);
};

export const reconcileDispatchingExecutionRelocations = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT relocation_id AS relocationId FROM execution_relocation_operations
       WHERE state IN ('prepared', 'dispatching') ORDER BY sequence LIMIT 129`,
    )
    .all();
  if (rows.length > 128) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight relocation count exceeds its bound.",
    );
  }
  rows.forEach((row) => {
    markUnknownRelocation(database, recordedAt, row);
  });
  return rows.length;
};

const reconcileResultFromCommand = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionRelocationReconcileResult => {
  const payload = Schema.decodeUnknownSync(
    Schema.Struct({ relocationId: Schema.String }),
  )(JSON.parse(result.resultJson));
  return executionRelocationReconcileResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: RECONCILE_METHOD,
    operation: readOperation(database, payload.relocationId),
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

const requireUnknownOperation = (
  current: ExecutionRelocationOperation,
  expectedOperationRevision: string,
): void => {
  if (
    current.revision === expectedOperationRevision &&
    current.state === "outcome_unknown"
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The relocation operation changed before reconciliation.",
    true,
  );
};

export const reconcileExecutionRelocation = (
  database: DatabaseSync,
  input: {
    readonly parameters: ExecutionRelocationReconcileParameters;
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
): ExecutionRelocationReconcileResult => {
  const parameters = executionRelocationReconcileParametersSchema.parse(
    input.parameters,
  );
  const existing = findPersistedCommand(database, {
    actorId: ACTOR_ID,
    commandId: parameters.commandId,
    method: RECONCILE_METHOD,
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined)
    return reconcileResultFromCommand(database, parameters.commandId, existing);
  const current = readOperation(database, parameters.relocationId);
  requireUnknownOperation(current, parameters.expectedOperationRevision);
  const persisted = persistNewReconcile({
    current,
    database,
    parameters,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
  });
  return reconcileResultFromCommand(database, parameters.commandId, persisted);
};

const reconcileCommandInput = (input: {
  readonly current: ExecutionRelocationOperation;
  readonly parameters: ExecutionRelocationReconcileParameters;
  readonly requestDigest: string;
  readonly sessionRevision: bigint;
}) => ({
  actorId: ACTOR_ID,
  aggregateId: input.current.sessionId,
  aggregateType: "session" as const,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({ relocationId: input.current.id }),
  eventType: "execution.relocation.reconciled",
  expectedRevision: input.sessionRevision,
  method: RECONCILE_METHOD,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ relocationId: input.current.id }),
  targetId: input.current.sessionId,
  targetType: "session" as const,
});

const bumpUnknownRevision = (input: {
  readonly current: ExecutionRelocationOperation;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
}): void => {
  input.database
    .prepare(
      `UPDATE execution_relocation_operations
       SET revision = revision + 1, updated_at = ?
       WHERE relocation_id = ? AND revision = ? AND state = 'outcome_unknown'`,
    )
    .run(input.recordedAt, input.current.id, BigInt(input.current.revision));
};

const persistNewReconcile = (input: {
  readonly current: ExecutionRelocationOperation;
  readonly database: DatabaseSync;
  readonly parameters: ExecutionRelocationReconcileParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
}): PersistedCommandResult => {
  const session = readSession(input.database, input.current.sessionId);
  return commitCommandWithReceiptMutation({
    database: input.database,
    input: reconcileCommandInput({
      current: input.current,
      parameters: input.parameters,
      requestDigest: input.requestDigest,
      sessionRevision: session.revision,
    }),
    mutateAfterReceipt: () => {
      bumpUnknownRevision(input);
    },
    receiptId: newId("receipt"),
    recordedAt: input.recordedAt,
  });
};
