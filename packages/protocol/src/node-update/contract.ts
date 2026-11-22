import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  nodeUpdatePauseParametersEffectSchema,
  nodeUpdatePauseResultEffectSchema,
  nodeUpdateResumeParametersEffectSchema,
  nodeUpdateResumeResultEffectSchema,
  nodeUpdateRollbackConfirmParametersEffectSchema,
  nodeUpdateRollbackConfirmResultEffectSchema,
  nodeUpdateRollbackPreviewParametersEffectSchema,
  nodeUpdateRollbackPreviewResultEffectSchema,
  nodeUpdateShowResultEffectSchema,
} from "./effect-schema.js";

const make = makeEffectRuntimeSchema;

export const nodeUpdateShowResultSchema = make(
  nodeUpdateShowResultEffectSchema,
);
export type NodeUpdateShowResult = InferRuntimeSchema<
  typeof nodeUpdateShowResultSchema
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
