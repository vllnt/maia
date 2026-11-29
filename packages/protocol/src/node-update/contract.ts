import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  nodeUpdateApplyConfirmParametersEffectSchema,
  nodeUpdateApplyConfirmResultEffectSchema,
  nodeUpdateApplyPreviewParametersEffectSchema,
  nodeUpdateApplyPreviewResultEffectSchema,
  nodeUpdateCheckResultEffectSchema,
  nodeUpdatePauseParametersEffectSchema,
  nodeUpdatePauseResultEffectSchema,
  nodeUpdatePolicyGetResultEffectSchema,
  nodeUpdatePolicySetParametersEffectSchema,
  nodeUpdatePolicySetResultEffectSchema,
  nodeUpdateResumeParametersEffectSchema,
  nodeUpdateResumeResultEffectSchema,
  nodeUpdateRollbackConfirmParametersEffectSchema,
  nodeUpdateRollbackConfirmResultEffectSchema,
  nodeUpdateRollbackPreviewParametersEffectSchema,
  nodeUpdateRollbackPreviewResultEffectSchema,
  nodeUpdateShowResultEffectSchema,
  nodeUpdateStatusResultEffectSchema,
} from "./effect-schema.js";

const make = makeEffectRuntimeSchema;

export const nodeUpdateShowResultSchema = make(
  nodeUpdateShowResultEffectSchema,
);
export type NodeUpdateShowResult = InferRuntimeSchema<
  typeof nodeUpdateShowResultSchema
>;

export const nodeUpdateCheckResultSchema = make(
  nodeUpdateCheckResultEffectSchema,
);
export type NodeUpdateCheckResult = InferRuntimeSchema<
  typeof nodeUpdateCheckResultSchema
>;

export const nodeUpdateStatusResultSchema = make(
  nodeUpdateStatusResultEffectSchema,
);
export type NodeUpdateStatusResult = InferRuntimeSchema<
  typeof nodeUpdateStatusResultSchema
>;

export const nodeUpdatePolicyGetResultSchema = make(
  nodeUpdatePolicyGetResultEffectSchema,
);
export type NodeUpdatePolicyGetResult = InferRuntimeSchema<
  typeof nodeUpdatePolicyGetResultSchema
>;

export const nodeUpdatePolicySetParametersSchema = make(
  nodeUpdatePolicySetParametersEffectSchema,
);
export type NodeUpdatePolicySetParameters = InferRuntimeSchema<
  typeof nodeUpdatePolicySetParametersSchema
>;
export const nodeUpdatePolicySetResultSchema = make(
  nodeUpdatePolicySetResultEffectSchema,
);
export type NodeUpdatePolicySetResult = InferRuntimeSchema<
  typeof nodeUpdatePolicySetResultSchema
>;

export const nodeUpdatePauseParametersSchema = make(
  nodeUpdatePauseParametersEffectSchema,
);
export type NodeUpdatePauseParameters = InferRuntimeSchema<
  typeof nodeUpdatePauseParametersSchema
>;
export const nodeUpdatePauseResultSchema = make(
  nodeUpdatePauseResultEffectSchema,
);
export type NodeUpdatePauseResult = InferRuntimeSchema<
  typeof nodeUpdatePauseResultSchema
>;

export const nodeUpdateResumeParametersSchema = make(
  nodeUpdateResumeParametersEffectSchema,
);
export type NodeUpdateResumeParameters = InferRuntimeSchema<
  typeof nodeUpdateResumeParametersSchema
>;
export const nodeUpdateResumeResultSchema = make(
  nodeUpdateResumeResultEffectSchema,
);
export type NodeUpdateResumeResult = InferRuntimeSchema<
  typeof nodeUpdateResumeResultSchema
>;

export const nodeUpdateRollbackPreviewParametersSchema = make(
  nodeUpdateRollbackPreviewParametersEffectSchema,
);
export type NodeUpdateRollbackPreviewParameters = InferRuntimeSchema<
  typeof nodeUpdateRollbackPreviewParametersSchema
>;
export const nodeUpdateRollbackPreviewResultSchema = make(
  nodeUpdateRollbackPreviewResultEffectSchema,
);
export type NodeUpdateRollbackPreviewResult = InferRuntimeSchema<
  typeof nodeUpdateRollbackPreviewResultSchema
>;

export const nodeUpdateRollbackConfirmParametersSchema = make(
  nodeUpdateRollbackConfirmParametersEffectSchema,
);
export type NodeUpdateRollbackConfirmParameters = InferRuntimeSchema<
  typeof nodeUpdateRollbackConfirmParametersSchema
>;
export const nodeUpdateRollbackConfirmResultSchema = make(
  nodeUpdateRollbackConfirmResultEffectSchema,
);
export type NodeUpdateRollbackConfirmResult = InferRuntimeSchema<
  typeof nodeUpdateRollbackConfirmResultSchema
>;

export const nodeUpdateApplyPreviewParametersSchema = make(
  nodeUpdateApplyPreviewParametersEffectSchema,
);
export type NodeUpdateApplyPreviewParameters = InferRuntimeSchema<
  typeof nodeUpdateApplyPreviewParametersSchema
>;
export const nodeUpdateApplyPreviewResultSchema = make(
  nodeUpdateApplyPreviewResultEffectSchema,
);
export type NodeUpdateApplyPreviewResult = InferRuntimeSchema<
  typeof nodeUpdateApplyPreviewResultSchema
>;

export const nodeUpdateApplyConfirmParametersSchema = make(
  nodeUpdateApplyConfirmParametersEffectSchema,
);
export type NodeUpdateApplyConfirmParameters = InferRuntimeSchema<
  typeof nodeUpdateApplyConfirmParametersSchema
>;
export const nodeUpdateApplyConfirmResultSchema = make(
  nodeUpdateApplyConfirmResultEffectSchema,
);
export type NodeUpdateApplyConfirmResult = InferRuntimeSchema<
  typeof nodeUpdateApplyConfirmResultSchema
>;
