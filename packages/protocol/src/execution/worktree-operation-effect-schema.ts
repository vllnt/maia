import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import {
  workspaceCheckoutEffectSchema,
  workspaceEffectSchema,
} from "../project-workspace/effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { EXECUTION_SCHEMA_VERSION, LOCAL_HOST_PROVIDER_ID } from "./version.js";
import {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  LOCAL_WORKTREE_PROFILE_ID,
  LOCAL_WORKTREE_VARIANT,
  MAX_EXECUTION_WORKTREE_BRANCH_BYTES,
  MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES,
  MAX_EXECUTION_WORKTREE_PATH_BYTES,
  MAX_EXECUTION_WORKTREE_REMOVE_BLOCKERS,
} from "./worktree-operation-version.js";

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
const boundedBranchEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(
    (value) =>
      !value.startsWith("-") &&
      utf8Bytes(value) <= MAX_EXECUTION_WORKTREE_BRANCH_BYTES &&
      Array.from(value, (character) => {
        const point = character.codePointAt(0);
        return point !== undefined && point > 31 && point !== 127;
      }).every(Boolean),
    { expected: "a bounded Git branch name without option ambiguity" },
  ),
);

export const executionWorktreeCreateParametersEffectSchema = Schema.Struct({
  baseRevision: gitRevisionEffectSchema,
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
  checkoutId: protocolIdentifierEffectSchema,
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
  checkout: workspaceCheckoutEffectSchema,
  delivery: Schema.Literals(["duplicate", "new"]),
  operation: executionWorktreeOperationEffectSchema,
  receipt: commandReceiptEffectSchema,
  workspace: workspaceEffectSchema,
} as const;

type WorktreeMutationProjection = {
  readonly checkout: {
    readonly id: string;
    readonly mode: string;
    readonly repositoryId: string;
    readonly workspaceId: string;
  };
  readonly method: string;
  readonly operation: {
    readonly checkoutId: string;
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

const worktreeMutationReceiptMatches = (
  result: WorktreeMutationProjection,
): boolean =>
  result.workspace.kind === "git-worktree" &&
  result.workspace.id === result.operation.workspaceId &&
  result.checkout.id === result.operation.checkoutId &&
  result.checkout.mode === "git-worktree" &&
  result.checkout.repositoryId === result.operation.repositoryId &&
  result.checkout.workspaceId === result.workspace.id &&
  result.operation.kind ===
    (result.method === "execution.worktree.create" ? "create" : "import") &&
  result.receipt.actorId === "actor_local_user" &&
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
  checkout: workspaceCheckoutEffectSchema,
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
      result.checkout.id === result.latestOperation.checkoutId &&
      result.checkout.mode === "git-worktree" &&
      result.checkout.repositoryId === result.latestOperation.repositoryId &&
      result.checkout.workspaceId === result.workspace.id &&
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
      result.receipt.actorId === "actor_local_user" &&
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
  checkoutId: protocolIdentifierEffectSchema,
  checkoutRevision: revisionEffectSchema,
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

export const executionWorktreePrivateEffectSchemas = {
  boundedAbsolutePathEffectSchema,
  boundedBranchEffectSchema,
  gitRevisionEffectSchema,
  removePlanEffectSchema,
  sha256DigestEffectSchema,
} as const;
