import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  executionWorktreeCheckpointCreateParametersEffectSchema,
  executionWorktreeCheckpointCreateResultEffectSchema,
  executionWorktreeCheckpointEffectSchema,
  executionWorktreeCheckpointOperationEffectSchema,
  executionWorktreeCheckpointShowParametersEffectSchema,
  executionWorktreeCheckpointShowResultEffectSchema,
  executionWorktreeCreateParametersEffectSchema,
  executionWorktreeCreateResultEffectSchema,
  executionWorktreeFailureEffectSchema,
  executionWorktreeImportParametersEffectSchema,
  executionWorktreeImportResultEffectSchema,
  executionWorktreeInstanceEffectSchema,
  executionWorktreeOperationEffectSchema,
  executionWorktreeReconcileParametersEffectSchema,
  executionWorktreeReconcileResultEffectSchema,
  executionWorktreeRemoveApplyParametersEffectSchema,
  executionWorktreeRemoveApplyResultEffectSchema,
  executionWorktreeRemoveBlockerEffectSchema,
  executionWorktreeRemovePlanParametersEffectSchema,
  executionWorktreeRemovePlanResultEffectSchema,
  executionWorktreeRequestPayloadEffectSchema,
  executionWorktreeStatusParametersEffectSchema,
  executionWorktreeStatusResultEffectSchema,
  executionWorktreeSuccessResultEffectSchema,
} from "./worktree-operation-effect-schema.js";

export const executionWorktreeInstanceSchema = makeEffectRuntimeSchema(
  executionWorktreeInstanceEffectSchema,
);
export type ExecutionWorktreeInstance = InferRuntimeSchema<
  typeof executionWorktreeInstanceSchema
>;

export const executionWorktreeOperationSchema = makeEffectRuntimeSchema(
  executionWorktreeOperationEffectSchema,
);
export type ExecutionWorktreeOperation = InferRuntimeSchema<
  typeof executionWorktreeOperationSchema
>;
export const executionWorktreeFailureSchema = makeEffectRuntimeSchema(
  executionWorktreeFailureEffectSchema,
);
export type ExecutionWorktreeFailure = InferRuntimeSchema<
  typeof executionWorktreeFailureSchema
>;

export const executionWorktreeCreateParametersSchema = makeEffectRuntimeSchema(
  executionWorktreeCreateParametersEffectSchema,
);
export type ExecutionWorktreeCreateParameters = InferRuntimeSchema<
  typeof executionWorktreeCreateParametersSchema
>;
export const executionWorktreeCreateResultSchema = makeEffectRuntimeSchema(
  executionWorktreeCreateResultEffectSchema,
);
export type ExecutionWorktreeCreateResult = InferRuntimeSchema<
  typeof executionWorktreeCreateResultSchema
>;

export const executionWorktreeImportParametersSchema = makeEffectRuntimeSchema(
  executionWorktreeImportParametersEffectSchema,
);
export type ExecutionWorktreeImportParameters = InferRuntimeSchema<
  typeof executionWorktreeImportParametersSchema
>;
export const executionWorktreeImportResultSchema = makeEffectRuntimeSchema(
  executionWorktreeImportResultEffectSchema,
);
export type ExecutionWorktreeImportResult = InferRuntimeSchema<
  typeof executionWorktreeImportResultSchema
>;

export const executionWorktreeStatusParametersSchema = makeEffectRuntimeSchema(
  executionWorktreeStatusParametersEffectSchema,
);
export type ExecutionWorktreeStatusParameters = InferRuntimeSchema<
  typeof executionWorktreeStatusParametersSchema
>;
export const executionWorktreeStatusResultSchema = makeEffectRuntimeSchema(
  executionWorktreeStatusResultEffectSchema,
);
export type ExecutionWorktreeStatusResult = InferRuntimeSchema<
  typeof executionWorktreeStatusResultSchema
>;

export const executionWorktreeReconcileParametersSchema =
  makeEffectRuntimeSchema(executionWorktreeReconcileParametersEffectSchema);
export type ExecutionWorktreeReconcileParameters = InferRuntimeSchema<
  typeof executionWorktreeReconcileParametersSchema
>;
export const executionWorktreeReconcileResultSchema = makeEffectRuntimeSchema(
  executionWorktreeReconcileResultEffectSchema,
);
export type ExecutionWorktreeReconcileResult = InferRuntimeSchema<
  typeof executionWorktreeReconcileResultSchema
>;

export const executionWorktreeRemovePlanParametersSchema =
  makeEffectRuntimeSchema(executionWorktreeRemovePlanParametersEffectSchema);
export type ExecutionWorktreeRemovePlanParameters = InferRuntimeSchema<
  typeof executionWorktreeRemovePlanParametersSchema
>;
export const executionWorktreeRemovePlanResultSchema = makeEffectRuntimeSchema(
  executionWorktreeRemovePlanResultEffectSchema,
);
export type ExecutionWorktreeRemovePlanResult = InferRuntimeSchema<
  typeof executionWorktreeRemovePlanResultSchema
>;
export const executionWorktreeRemoveBlockerSchema = makeEffectRuntimeSchema(
  executionWorktreeRemoveBlockerEffectSchema,
);
export type ExecutionWorktreeRemoveBlocker = InferRuntimeSchema<
  typeof executionWorktreeRemoveBlockerSchema
>;
export const executionWorktreeRemoveApplyParametersSchema =
  makeEffectRuntimeSchema(executionWorktreeRemoveApplyParametersEffectSchema);
export type ExecutionWorktreeRemoveApplyParameters = InferRuntimeSchema<
  typeof executionWorktreeRemoveApplyParametersSchema
>;
export const executionWorktreeRemoveApplyResultSchema = makeEffectRuntimeSchema(
  executionWorktreeRemoveApplyResultEffectSchema,
);
export type ExecutionWorktreeRemoveApplyResult = InferRuntimeSchema<
  typeof executionWorktreeRemoveApplyResultSchema
>;

export const executionWorktreeCheckpointOperationSchema =
  makeEffectRuntimeSchema(executionWorktreeCheckpointOperationEffectSchema);
export type ExecutionWorktreeCheckpointOperation = InferRuntimeSchema<
  typeof executionWorktreeCheckpointOperationSchema
>;
export const executionWorktreeCheckpointSchema = makeEffectRuntimeSchema(
  executionWorktreeCheckpointEffectSchema,
);
export type ExecutionWorktreeCheckpoint = InferRuntimeSchema<
  typeof executionWorktreeCheckpointSchema
>;
export const executionWorktreeCheckpointCreateParametersSchema =
  makeEffectRuntimeSchema(
    executionWorktreeCheckpointCreateParametersEffectSchema,
  );
export type ExecutionWorktreeCheckpointCreateParameters = InferRuntimeSchema<
  typeof executionWorktreeCheckpointCreateParametersSchema
>;
export const executionWorktreeCheckpointCreateResultSchema =
  makeEffectRuntimeSchema(executionWorktreeCheckpointCreateResultEffectSchema);
export type ExecutionWorktreeCheckpointCreateResult = InferRuntimeSchema<
  typeof executionWorktreeCheckpointCreateResultSchema
>;
export const executionWorktreeCheckpointShowParametersSchema =
  makeEffectRuntimeSchema(
    executionWorktreeCheckpointShowParametersEffectSchema,
  );
export type ExecutionWorktreeCheckpointShowParameters = InferRuntimeSchema<
  typeof executionWorktreeCheckpointShowParametersSchema
>;
export const executionWorktreeCheckpointShowResultSchema =
  makeEffectRuntimeSchema(executionWorktreeCheckpointShowResultEffectSchema);
export type ExecutionWorktreeCheckpointShowResult = InferRuntimeSchema<
  typeof executionWorktreeCheckpointShowResultSchema
>;

export const executionWorktreeRequestPayloadSchema = makeEffectRuntimeSchema(
  executionWorktreeRequestPayloadEffectSchema,
);
export type ExecutionWorktreeRequestPayload = InferRuntimeSchema<
  typeof executionWorktreeRequestPayloadSchema
>;
export const executionWorktreeSuccessResultSchema = makeEffectRuntimeSchema(
  executionWorktreeSuccessResultEffectSchema,
);
export type ExecutionWorktreeSuccessResult = InferRuntimeSchema<
  typeof executionWorktreeSuccessResultSchema
>;

export {
  EXECUTION_WORKTREE_SCHEMA_VERSION,
  LOCAL_WORKTREE_PROFILE_ID,
  LOCAL_WORKTREE_VARIANT,
  MAX_EXECUTION_WORKTREE_BRANCH_BYTES,
  MAX_EXECUTION_WORKTREE_CHECKPOINT_BYTES,
  MAX_EXECUTION_WORKTREE_PATH_BYTES,
  MAX_EXECUTION_WORKTREE_REMOVE_BLOCKERS,
} from "./worktree-operation-version.js";
