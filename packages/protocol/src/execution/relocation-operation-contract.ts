import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  executionRelocationApplyParametersEffectSchema,
  executionRelocationApplyResultEffectSchema,
  executionRelocationBlockerEffectSchema,
  executionRelocationCheckpointEffectSchema,
  executionRelocationOperationEffectSchema,
  executionRelocationPhaseEffectSchema,
  executionRelocationPlanParametersEffectSchema,
  executionRelocationPlanResultEffectSchema,
  executionRelocationReconcileParametersEffectSchema,
  executionRelocationReconcileResultEffectSchema,
  executionRelocationShowParametersEffectSchema,
  executionRelocationShowResultEffectSchema,
} from "./relocation-operation-effect-schema.js";

export const executionRelocationBlockerSchema = makeEffectRuntimeSchema(
  executionRelocationBlockerEffectSchema,
);
export type ExecutionRelocationBlocker = InferRuntimeSchema<
  typeof executionRelocationBlockerSchema
>;

export const executionRelocationPhaseSchema = makeEffectRuntimeSchema(
  executionRelocationPhaseEffectSchema,
);
export type ExecutionRelocationPhase = InferRuntimeSchema<
  typeof executionRelocationPhaseSchema
>;

export const executionRelocationCheckpointSchema = makeEffectRuntimeSchema(
  executionRelocationCheckpointEffectSchema,
);
export type ExecutionRelocationCheckpoint = InferRuntimeSchema<
  typeof executionRelocationCheckpointSchema
>;

export const executionRelocationOperationSchema = makeEffectRuntimeSchema(
  executionRelocationOperationEffectSchema,
);
export type ExecutionRelocationOperation = InferRuntimeSchema<
  typeof executionRelocationOperationSchema
>;

export const executionRelocationPlanParametersSchema = makeEffectRuntimeSchema(
  executionRelocationPlanParametersEffectSchema,
);
export type ExecutionRelocationPlanParameters = InferRuntimeSchema<
  typeof executionRelocationPlanParametersSchema
>;

export const executionRelocationPlanResultSchema = makeEffectRuntimeSchema(
  executionRelocationPlanResultEffectSchema,
);
export type ExecutionRelocationPlanResult = InferRuntimeSchema<
  typeof executionRelocationPlanResultSchema
>;

export const executionRelocationApplyParametersSchema = makeEffectRuntimeSchema(
  executionRelocationApplyParametersEffectSchema,
);
export type ExecutionRelocationApplyParameters = InferRuntimeSchema<
  typeof executionRelocationApplyParametersSchema
>;

export const executionRelocationApplyResultSchema = makeEffectRuntimeSchema(
  executionRelocationApplyResultEffectSchema,
);
export type ExecutionRelocationApplyResult = InferRuntimeSchema<
  typeof executionRelocationApplyResultSchema
>;

export const executionRelocationShowParametersSchema = makeEffectRuntimeSchema(
  executionRelocationShowParametersEffectSchema,
);
export type ExecutionRelocationShowParameters = InferRuntimeSchema<
  typeof executionRelocationShowParametersSchema
>;

export const executionRelocationShowResultSchema = makeEffectRuntimeSchema(
  executionRelocationShowResultEffectSchema,
);
export type ExecutionRelocationShowResult = InferRuntimeSchema<
  typeof executionRelocationShowResultSchema
>;

export const executionRelocationReconcileParametersSchema =
  makeEffectRuntimeSchema(executionRelocationReconcileParametersEffectSchema);
export type ExecutionRelocationReconcileParameters = InferRuntimeSchema<
  typeof executionRelocationReconcileParametersSchema
>;

export const executionRelocationReconcileResultSchema = makeEffectRuntimeSchema(
  executionRelocationReconcileResultEffectSchema,
);
export type ExecutionRelocationReconcileResult = InferRuntimeSchema<
  typeof executionRelocationReconcileResultSchema
>;

export {
  EXECUTION_RELOCATION_SCHEMA_VERSION,
  MAX_EXECUTION_RELOCATION_BLOCKERS,
  MAX_EXECUTION_RELOCATION_CHECKPOINT_BYTES,
} from "./relocation-operation-version.js";
