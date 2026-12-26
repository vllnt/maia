import {
  type ExecutionWorktreeOperation,
  type ExecutionWorktreeReconcileParameters,
  executionWorktreeReconcileParametersSchema,
  type ExecutionWorktreeReconcileResult,
  executionWorktreeReconcileResultSchema,
} from "@maiaos/protocol/execution-candidate";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithReceiptMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";

import { updateWorkspaceRevision } from "./claim.js";
import {
  readExecutionWorktreeOperation,
  readLaunch,
  readWorkspaceAggregateRevision,
} from "./queries.js";
import {
  ACTOR_ID,
  type ExecutionWorktreeSettlement,
  MAX_IN_FLIGHT_WORKTREE_OPERATIONS,
  newId,
  operationIdFromCommand,
  WORKSPACE_AGGREGATE,
  type WorktreeOperationDatabase,
} from "./records.js";
import {
  settleExecutionWorktreeOperation,
  settleWorktreeByKind,
} from "./settle.js";

type ReconcileWorktreeInput = {
  readonly actorId?: string;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly recordedAt: string;
  readonly requestDigest: string;
  readonly settlement?: Extract<
    ExecutionWorktreeSettlement,
    { readonly state: "failed" | "succeeded" }
  >;
};

const reconcileResultFromCommand = (
  database: WorktreeOperationDatabase,
  commandId: string,
  result: PersistedCommandResult,
): ExecutionWorktreeReconcileResult =>
  executionWorktreeReconcileResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    method: "execution.worktree.reconcile",
    operation: readExecutionWorktreeOperation(
      database,
      operationIdFromCommand(result),
    ),
    receipt: commandReceiptFromPersisted(commandId, result),
  });

const replayReconciliation = (
  database: WorktreeOperationDatabase,
  parameters: ExecutionWorktreeReconcileParameters,
  rawInput: ReconcileWorktreeInput,
): ExecutionWorktreeReconcileResult | undefined => {
  const existing = findPersistedCommand(database, {
    actorId: rawInput.actorId ?? ACTOR_ID,
    commandId: parameters.commandId,
    method: "execution.worktree.reconcile",
    requestDigest: rawInput.requestDigest,
  });
  return existing === undefined
    ? undefined
    : reconcileResultFromCommand(database, parameters.commandId, existing);
};

const requireReconcileTarget = (
  database: WorktreeOperationDatabase,
  parameters: ExecutionWorktreeReconcileParameters,
): ExecutionWorktreeOperation => {
  const current = readExecutionWorktreeOperation(
    database,
    parameters.operationId,
  );
  if (
    current.revision !== parameters.expectedOperationRevision ||
    !["cleanup_unknown", "outcome_unknown"].includes(current.state)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree operation changed before reconciliation.",
      true,
    );
  }
  return current;
};

const reconciliationCommand = (input: {
  readonly actorId: string;
  readonly current: ExecutionWorktreeOperation;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly requestDigest: string;
  readonly workspaceRevision: bigint;
}) => ({
  actorId: input.actorId,
  aggregateId: input.current.workspaceId,
  aggregateType: WORKSPACE_AGGREGATE,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({ operationId: input.current.id }),
  eventType: "execution.worktree.reconciled",
  expectedRevision: input.workspaceRevision,
  method: "execution.worktree.reconcile",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ operationId: input.current.id }),
  targetId: input.current.workspaceId,
  targetType: WORKSPACE_AGGREGATE,
});

type ApplyReconciliationInput = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly nextWorkspaceRevision: bigint;
  readonly recordedAt: string;
  readonly settlement?: ReconcileWorktreeInput["settlement"];
};

const settleReconciliation = (
  input: ApplyReconciliationInput & {
    readonly settlement: NonNullable<ApplyReconciliationInput["settlement"]>;
  },
): void => {
  settleWorktreeByKind({
    current: input.current,
    database: input.database,
    expectedState: "outcome_unknown",
    launch: readLaunch(input.database, input.current.id),
    nextWorkspaceRevision: input.nextWorkspaceRevision,
    request: {
      operationId: input.current.id,
      recordedAt: input.recordedAt,
      settlement: input.settlement,
    },
  });
};

const advanceUnresolvedReconciliation = (
  input: ApplyReconciliationInput,
): void => {
  const operation = input.database
    .prepare(
      `UPDATE execution_worktree_operations
       SET revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND revision = ? AND state = ?`,
    )
    .run(
      input.recordedAt,
      input.current.id,
      BigInt(input.current.revision),
      input.current.state,
    );
  if (operation.changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The worktree operation changed during reconciliation.",
    true,
  );
};

const applyReconciliation = (input: ApplyReconciliationInput): void => {
  if (
    input.settlement !== undefined &&
    input.current.state === "outcome_unknown"
  ) {
    settleReconciliation({ ...input, settlement: input.settlement });
  } else {
    advanceUnresolvedReconciliation(input);
  }
  updateWorkspaceRevision({
    database: input.database,
    nextRevision: input.nextWorkspaceRevision,
    previousRevision: input.nextWorkspaceRevision - 1n,
    recordedAt: input.recordedAt,
    workspaceId: input.current.workspaceId,
  });
};

type CommitReconciliationInput = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly parameters: ExecutionWorktreeReconcileParameters;
  readonly rawInput: ReconcileWorktreeInput;
};

const applyReconciliationReceipt = (
  input: CommitReconciliationInput,
  aggregateRevision: string,
): void => {
  applyReconciliation({
    current: input.current,
    database: input.database,
    nextWorkspaceRevision: BigInt(aggregateRevision),
    recordedAt: input.rawInput.recordedAt,
    ...(input.rawInput.settlement === undefined
      ? {}
      : { settlement: input.rawInput.settlement }),
  });
};

const commitReconciliation = (
  input: CommitReconciliationInput,
): PersistedCommandResult =>
  commitCommandWithReceiptMutation({
    database: input.database,
    input: reconciliationCommand({
      actorId: input.rawInput.actorId ?? ACTOR_ID,
      current: input.current,
      parameters: input.parameters,
      requestDigest: input.rawInput.requestDigest,
      workspaceRevision: readWorkspaceAggregateRevision(
        input.database,
        input.current.workspaceId,
      ),
    }),
    mutateAfterReceipt: (receipt) => {
      applyReconciliationReceipt(input, receipt.aggregateRevision);
    },
    receiptId: newId("receipt"),
    recordedAt: input.rawInput.recordedAt,
  });

export const reconcileExecutionWorktreeOperation = (
  database: WorktreeOperationDatabase,
  rawInput: ReconcileWorktreeInput,
): ExecutionWorktreeReconcileResult => {
  const parameters = executionWorktreeReconcileParametersSchema.parse(
    rawInput.parameters,
  );
  const replay = replayReconciliation(database, parameters, rawInput);
  if (replay !== undefined) return replay;
  const current = requireReconcileTarget(database, parameters);
  const result = commitReconciliation({
    current,
    database,
    parameters,
    rawInput,
  });
  return reconcileResultFromCommand(database, parameters.commandId, result);
};

export const reconcileDispatchingExecutionWorktrees = (
  database: WorktreeOperationDatabase,
  recordedAt: string,
): number => {
  const rows = database
    .prepare(
      `SELECT operation_id AS operationId
       FROM execution_worktree_operations WHERE state = 'dispatching'
       ORDER BY sequence LIMIT ?`,
    )
    .all(MAX_IN_FLIGHT_WORKTREE_OPERATIONS + 1);
  if (rows.length > MAX_IN_FLIGHT_WORKTREE_OPERATIONS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The in-flight worktree operation count exceeds its bound.",
    );
  }
  rows.forEach((row) => {
    const operationId = Schema.decodeUnknownSync(
      Schema.Struct({ operationId: Schema.String }),
    )(row).operationId;
    settleExecutionWorktreeOperation(database, {
      operationId,
      recordedAt,
      settlement: { state: "outcome_unknown" },
    });
  });
  return rows.length;
};
