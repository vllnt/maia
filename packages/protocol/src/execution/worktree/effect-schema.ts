import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import {
  checkoutFolderEffectSchema,
  workspaceEffectSchema,
} from "../../project-workspace/effect-schema.js";
import {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_HOST_PROVIDER_ID,
} from "../catalog/index.js";

import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  LOCAL_WORKTREE_PROFILE_ID,
  LOCAL_WORKTREE_VARIANT,
  MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES,
  MAX_EXECUTION_WORKTREE_PATH_BYTES,
  MAX_EXECUTION_WORKTREE_REMOVE_BLOCKERS,
} from "./version.js";

const utf8Bytes = (value: string): number =>
  new TextEncoder().encode(value).byteLength;
const revisionEffectSchema = aggregateRevisionEffectSchema;
const gitRevisionEffectSchema = Schema.String.check(
  Schema.makeFilter((value) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value), {
    expected: "an exact Git object revision",
  }),
);
const sha256DigestEffectSchema = Schema.String.check(
  Schema.makeFilter((value) => /^sha256:[a-f0-9]{64}$/u.test(value), {
    expected: "a lowercase SHA-256 digest",
  }),
);
const boundedAbsolutePathEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(
    (value) =>
      !value.includes("\0") &&
      utf8Bytes(value) <= MAX_EXECUTION_WORKTREE_PATH_BYTES &&
      (value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value)),
    { expected: "a bounded absolute worktree path without NUL bytes" },
  ),
);
/**
 * A branch a caller names for a new worktree: under `maia/`, one component,
 * single dots between word runs, never `.lock`. The worktree owner refuses one
 * that already exists with `branch_conflict`.
 */
export const worktreeBranchNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(6, 160),
  Schema.makeFilter(
    (value) =>
      /^maia\/[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/u.test(value) &&
      !value.endsWith(".lock"),
    {
      expected:
        "a branch 'maia/<name>' of up to 160 bytes: letters, digits, '_', '-' and single inner dots, not ending in '.lock'",
    },
  ),
);

export const executionWorktreeCreateParametersEffectSchema = Schema.Struct({
  baseRevision: gitRevisionEffectSchema,
  /** The new branch; `maia/<workspace id>` when absent. */
  branch: Schema.optional(worktreeBranchNameEffectSchema),
  commandId: protocolIdentifierEffectSchema,
  expectedProjectRevision: revisionEffectSchema,
  kind: Schema.Literal("git-worktree"),
  projectId: protocolIdentifierEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
});

export const executionWorktreeImportParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedProjectRevision: revisionEffectSchema,
  kind: Schema.Literal("git-worktree"),
  projectId: protocolIdentifierEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
  rootPath: boundedAbsolutePathEffectSchema,
});

const worktreeOperationCommonFields = {
  checkoutFolderId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  id: protocolIdentifierEffectSchema,
  kind: Schema.Literals(["create", "import", "remove"]),
  repositoryId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_WORKTREE_SCHEMA_VERSION),
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
} as const;

const pendingWorktreeOperationEffectSchema = Schema.Struct({
  ...worktreeOperationCommonFields,
  cleanup: Schema.Literal("pending"),
  state: Schema.Literals(["prepared", "dispatching"]),
});
const succeededWorktreeOperationEffectSchema = Schema.Struct({
  ...worktreeOperationCommonFields,
  cleanup: Schema.Literal("clean"),
  instanceId: Schema.optional(protocolIdentifierEffectSchema),
  state: Schema.Literal("succeeded"),
});
export const executionWorktreeFailureEffectSchema = Schema.Literals([
  "branch_conflict",
  "checkpoint_too_large",
  "git_failed",
  "identity_changed",
  "path_conflict",
  "repository_changed",
  "worktree_active",
  "worktree_dirty",
  "worktree_missing",
  "worktree_moved",
]);
const failedWorktreeOperationEffectSchema = Schema.Struct({
  ...worktreeOperationCommonFields,
  cleanup: Schema.Literal("clean"),
  failure: executionWorktreeFailureEffectSchema,
  state: Schema.Literal("failed"),
});
const unknownWorktreeOperationEffectSchema = Schema.Struct({
  ...worktreeOperationCommonFields,
  cleanup: Schema.Literal("unknown"),
  state: Schema.Literals(["cleanup_unknown", "outcome_unknown"]),
});

export const executionWorktreeOperationEffectSchema = Schema.Union([
  pendingWorktreeOperationEffectSchema,
  succeededWorktreeOperationEffectSchema,
  failedWorktreeOperationEffectSchema,
  unknownWorktreeOperationEffectSchema,
]);

const worktreeMutationResultFields = {
  checkoutFolder: checkoutFolderEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  operation: executionWorktreeOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
  workspace: workspaceEffectSchema,
} as const;

type WorktreeMutationProjection = {
  readonly checkoutFolder: {
    readonly id: string;
    readonly mode: string;
    readonly repositoryId: string;
    readonly workspaceId: string;
  };
  readonly method: string;
  readonly operation: {
    readonly checkoutFolderId: string;
    readonly commandId: string;
    readonly kind: string;
    readonly repositoryId: string;
    readonly workspaceId: string;
    readonly workspaceRevision: string;
  };
  readonly receipt: {
    readonly actorId: string;
    readonly aggregateRevision: string;
    readonly commandId: string;
    readonly method: string;
    readonly target: { readonly id: string; readonly type: string };
  };
  readonly workspace: { readonly id: string; readonly kind: string };
};

/**
 * Creating a worktree names the operator, or the Session that asked for its
 * coding child (`actor_<session-id>`). Import and removal name the operator.
 */
const worktreeCreateActor = (actorId: string, method: string): boolean =>
  actorId === "actor_local_user" ||
  (method === "execution.worktree.create" &&
    actorId.startsWith("actor_session_"));

const worktreeMutationReceiptMatches = (
  result: WorktreeMutationProjection,
): boolean =>
  result.workspace.kind === "git-worktree" &&
  result.workspace.id === result.operation.workspaceId &&
  result.checkoutFolder.id === result.operation.checkoutFolderId &&
  result.checkoutFolder.mode === "git-worktree" &&
  result.checkoutFolder.repositoryId === result.operation.repositoryId &&
  result.checkoutFolder.workspaceId === result.workspace.id &&
  result.operation.kind ===
    (result.method === "execution.worktree.create" ? "create" : "import") &&
  worktreeCreateActor(result.receipt.actorId, result.method) &&
  result.receipt.aggregateRevision === result.operation.workspaceRevision &&
  result.receipt.commandId === result.operation.commandId &&
  result.receipt.method === result.method &&
  result.receipt.target.id === result.operation.workspaceId &&
  result.receipt.target.type === "workspace";

export const executionWorktreeCreateResultEffectSchema = Schema.Struct({
  ...worktreeMutationResultFields,
  method: Schema.Literal("execution.worktree.create"),
}).check(
  Schema.makeFilter(worktreeMutationReceiptMatches, {
    expected: "an exact receipt-backed worktree creation projection",
  }),
);

export const executionWorktreeImportResultEffectSchema = Schema.Struct({
  ...worktreeMutationResultFields,
  method: Schema.Literal("execution.worktree.import"),
}).check(
  Schema.makeFilter(worktreeMutationReceiptMatches, {
    expected: "an exact receipt-backed worktree import projection",
  }),
);

export const executionWorktreeInstanceEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  profileId: Schema.Literal(LOCAL_WORKTREE_PROFILE_ID),
  providerId: Schema.Literal(LOCAL_HOST_PROVIDER_ID),
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_SCHEMA_VERSION),
  state: Schema.Literal("folder-bound"),
  trust: Schema.Literal("trusted_worktree"),
  workspaceId: protocolIdentifierEffectSchema,
});

export const executionWorktreeStatusParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});
export const executionWorktreeStatusResultEffectSchema = Schema.Struct({
  checkoutFolder: checkoutFolderEffectSchema,
  instance: Schema.optional(executionWorktreeInstanceEffectSchema),
  latestOperation: executionWorktreeOperationEffectSchema,
  method: Schema.Literal("execution.worktree.status"),
  trust: Schema.Literal("trusted_worktree"),
  variant: Schema.Literal(LOCAL_WORKTREE_VARIANT),
  workspace: workspaceEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.workspace.kind === "git-worktree" &&
      result.checkoutFolder.id === result.latestOperation.checkoutFolderId &&
      result.checkoutFolder.mode === "git-worktree" &&
      result.checkoutFolder.repositoryId ===
        result.latestOperation.repositoryId &&
      result.checkoutFolder.workspaceId === result.workspace.id &&
      result.latestOperation.workspaceId === result.workspace.id &&
      (result.instance === undefined ||
        result.instance.workspaceId === result.workspace.id),
    { expected: "one correlated trusted-worktree status projection" },
  ),
);

export const executionWorktreeReconcileParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedOperationRevision: revisionEffectSchema,
  operationId: protocolIdentifierEffectSchema,
});
export const executionWorktreeReconcileResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.worktree.reconcile"),
  operation: executionWorktreeOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      (result.receipt.actorId === "actor_local_user" ||
        result.receipt.actorId.startsWith("actor_session_")) &&
      result.receipt.method === result.method &&
      result.receipt.target.id === result.operation.workspaceId &&
      result.receipt.target.type === "workspace",
    { expected: "a receipt-backed worktree reconciliation projection" },
  ),
);

export const executionWorktreeRemovePlanParametersEffectSchema = Schema.Struct({
  workspaceId: protocolIdentifierEffectSchema,
});
export const executionWorktreeRemoveBlockerEffectSchema = Schema.Literals([
  "cleanup_not_owned",
  "execution_operation_active",
  "instance_changed",
  "placement_active",
  "session_active",
  "worktree_dirty",
  "worktree_missing",
  "worktree_moved",
]);
const removePlanEffectSchema = Schema.Struct({
  blockers: Schema.Array(executionWorktreeRemoveBlockerEffectSchema).check(
    Schema.isMaxLength(MAX_EXECUTION_WORKTREE_REMOVE_BLOCKERS),
  ),
  checkoutFolderId: protocolIdentifierEffectSchema,
  checkoutFolderRevision: revisionEffectSchema,
  digest: sha256DigestEffectSchema,
  eligible: Schema.Boolean,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  instanceRevision: revisionEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
}).check(
  Schema.makeFilter((plan) => plan.eligible === (plan.blockers.length === 0), {
    expected: "a removal plan whose eligibility matches its blockers",
  }),
);
export const executionWorktreeRemovePlanResultEffectSchema = Schema.Struct({
  method: Schema.Literal("execution.worktree.remove.plan"),
  plan: removePlanEffectSchema,
});
export const executionWorktreeRemoveApplyParametersEffectSchema = Schema.Struct(
  {
    commandId: protocolIdentifierEffectSchema,
    expectedWorkspaceRevision: revisionEffectSchema,
    planDigest: sha256DigestEffectSchema,
    planId: protocolIdentifierEffectSchema,
    workspaceId: protocolIdentifierEffectSchema,
  },
);
export const executionWorktreeRemoveApplyResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.worktree.remove.apply"),
  operation: executionWorktreeOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.operation.kind === "remove" &&
      result.receipt.actorId === "actor_local_user" &&
      result.receipt.aggregateRevision === result.operation.workspaceRevision &&
      result.receipt.commandId === result.operation.commandId &&
      result.receipt.method === result.method &&
      result.receipt.target.id === result.operation.workspaceId &&
      result.receipt.target.type === "workspace",
    { expected: "an exact receipt-backed worktree removal projection" },
  ),
);

const checkpointOperationCommonFields = {
  commandId: protocolIdentifierEffectSchema,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  instanceRevision: revisionEffectSchema,
  repositoryId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(EXECUTION_WORKTREE_SCHEMA_VERSION),
  workspaceId: protocolIdentifierEffectSchema,
} as const;
const pendingCheckpointOperationEffectSchema = Schema.Struct({
  ...checkpointOperationCommonFields,
  state: Schema.Literals(["prepared", "running"]),
});
const succeededCheckpointOperationEffectSchema = Schema.Struct({
  ...checkpointOperationCommonFields,
  checkpointId: protocolIdentifierEffectSchema,
  state: Schema.Literal("succeeded"),
});
const failedCheckpointOperationEffectSchema = Schema.Struct({
  ...checkpointOperationCommonFields,
  failure: Schema.Literals([
    "checkpoint_too_large",
    "identity_changed",
    "worktree_dirty",
  ]),
  state: Schema.Literal("failed"),
});
const unknownCheckpointOperationEffectSchema = Schema.Struct({
  ...checkpointOperationCommonFields,
  state: Schema.Literal("outcome_unknown"),
});
export const executionWorktreeCheckpointOperationEffectSchema = Schema.Union([
  pendingCheckpointOperationEffectSchema,
  succeededCheckpointOperationEffectSchema,
  failedCheckpointOperationEffectSchema,
  unknownCheckpointOperationEffectSchema,
]);

export const executionWorktreeCheckpointEffectSchema = Schema.Struct({
  byteLength: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES),
  ),
  contentDigest: sha256DigestEffectSchema,
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  kind: Schema.Literal("clean-git"),
  repositoryId: protocolIdentifierEffectSchema,
  revision: Schema.Literal("1"),
  schemaVersion: Schema.Literal(EXECUTION_WORKTREE_SCHEMA_VERSION),
  sourceRevision: gitRevisionEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});
export const executionWorktreeCheckpointCreateParametersEffectSchema =
  Schema.Struct({
    commandId: protocolIdentifierEffectSchema,
    expectedInstanceRevision: revisionEffectSchema,
    instanceId: protocolIdentifierEffectSchema,
  });
const checkpointCreateResultStructEffectSchema = Schema.Struct({
  checkpoint: Schema.optional(executionWorktreeCheckpointEffectSchema),
  delivery: Schema.Literals(["duplicate", "new"]),
  method: Schema.Literal("execution.checkpoint.create"),
  operation: executionWorktreeCheckpointOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
});
export const executionWorktreeCheckpointCreateResultEffectSchema =
  checkpointCreateResultStructEffectSchema.check(
    Schema.makeFilter(
      (result) =>
        result.receipt.actorId === "actor_local_user" &&
        result.receipt.aggregateRevision ===
          result.operation.instanceRevision &&
        result.receipt.commandId === result.operation.commandId &&
        result.receipt.method === result.method &&
        result.receipt.target.id === result.operation.instanceId &&
        result.receipt.target.type === "execution_instance" &&
        (result.operation.state === "succeeded"
          ? result.checkpoint?.id === result.operation.checkpointId &&
            result.checkpoint.instanceId === result.operation.instanceId &&
            result.checkpoint.repositoryId === result.operation.repositoryId &&
            result.checkpoint.workspaceId === result.operation.workspaceId
          : result.checkpoint === undefined),
      { expected: "an exact receipt-backed clean-Git checkpoint projection" },
    ),
  );
export const executionWorktreeCheckpointShowParametersEffectSchema =
  Schema.Struct({ checkpointId: protocolIdentifierEffectSchema });
export const executionWorktreeCheckpointShowResultEffectSchema = Schema.Struct({
  checkpoint: executionWorktreeCheckpointEffectSchema,
  method: Schema.Literal("execution.checkpoint.show"),
});

export const executionWorktreeRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("execution.worktree.create"),
    parameters: executionWorktreeCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.worktree.import"),
    parameters: executionWorktreeImportParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.worktree.status"),
    parameters: executionWorktreeStatusParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.worktree.reconcile"),
    parameters: executionWorktreeReconcileParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.worktree.remove.plan"),
    parameters: executionWorktreeRemovePlanParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.worktree.remove.apply"),
    parameters: executionWorktreeRemoveApplyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.checkpoint.create"),
    parameters: executionWorktreeCheckpointCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("execution.checkpoint.show"),
    parameters: executionWorktreeCheckpointShowParametersEffectSchema,
  }),
]);

export const executionWorktreeSuccessResultEffectSchema = Schema.Union([
  executionWorktreeCreateResultEffectSchema,
  executionWorktreeImportResultEffectSchema,
  executionWorktreeStatusResultEffectSchema,
  executionWorktreeReconcileResultEffectSchema,
  executionWorktreeRemovePlanResultEffectSchema,
  executionWorktreeRemoveApplyResultEffectSchema,
  executionWorktreeCheckpointCreateResultEffectSchema,
  executionWorktreeCheckpointShowResultEffectSchema,
]);
