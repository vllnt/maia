import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  connectionCapacitySetResultEffectSchema,
  connectionCreateResultEffectSchema,
  connectionGatewayCreateResultEffectSchema,
  connectionListResultEffectSchema,
  connectionLoginCompleteResultEffectSchema,
  connectionLoginStartResultEffectSchema,
  connectionModelsListResultEffectSchema,
  connectionShowResultEffectSchema,
  connectionStateSetResultEffectSchema,
  connectionUsageShowResultEffectSchema,
} from "./result-effect-schema.js";
import {
  connectionDetectParametersEffectSchema,
  connectionDetectResultEffectSchema,
  connectionSystemConfirmParametersEffectSchema,
  connectionSystemConfirmResultEffectSchema,
  connectionSystemPreviewParametersEffectSchema,
  connectionSystemPreviewResultEffectSchema,
  connectionUpkeepConfirmParametersEffectSchema,
  connectionUpkeepConfirmResultEffectSchema,
  connectionUpkeepPreviewParametersEffectSchema,
  connectionUpkeepPreviewResultEffectSchema,
  connectionUpkeepRefreshParametersEffectSchema,
  connectionUpkeepRefreshResultEffectSchema,
  detectedExecutorEffectSchema,
} from "./system-effect-schema.js";

export const connectionUsageShowResultSchema = makeEffectRuntimeSchema(
  connectionUsageShowResultEffectSchema,
);
export type ConnectionUsageShowResult = InferRuntimeSchema<
  typeof connectionUsageShowResultSchema
>;
export const connectionLoginStartResultSchema = makeEffectRuntimeSchema(
  connectionLoginStartResultEffectSchema,
);
export type ConnectionLoginStartResult = InferRuntimeSchema<
  typeof connectionLoginStartResultSchema
>;
export const connectionLoginCompleteResultSchema = makeEffectRuntimeSchema(
  connectionLoginCompleteResultEffectSchema,
);
export type ConnectionLoginCompleteResult = InferRuntimeSchema<
  typeof connectionLoginCompleteResultSchema
>;
export const connectionCapacitySetResultSchema = makeEffectRuntimeSchema(
  connectionCapacitySetResultEffectSchema,
);
export type ConnectionCapacitySetResult = InferRuntimeSchema<
  typeof connectionCapacitySetResultSchema
>;
export const connectionCreateResultSchema = makeEffectRuntimeSchema(
  connectionCreateResultEffectSchema,
);
export type ConnectionCreateResult = InferRuntimeSchema<
  typeof connectionCreateResultSchema
>;
export const connectionListResultSchema = makeEffectRuntimeSchema(
  connectionListResultEffectSchema,
);
export type ConnectionListResult = InferRuntimeSchema<
  typeof connectionListResultSchema
>;
export const connectionShowResultSchema = makeEffectRuntimeSchema(
  connectionShowResultEffectSchema,
);
export type ConnectionShowResult = InferRuntimeSchema<
  typeof connectionShowResultSchema
>;
export const connectionStateSetResultSchema = makeEffectRuntimeSchema(
  connectionStateSetResultEffectSchema,
);
export type ConnectionStateSetResult = InferRuntimeSchema<
  typeof connectionStateSetResultSchema
>;
export const connectionGatewayCreateResultSchema = makeEffectRuntimeSchema(
  connectionGatewayCreateResultEffectSchema,
);
export type ConnectionGatewayCreateResult = InferRuntimeSchema<
  typeof connectionGatewayCreateResultSchema
>;
export const connectionModelsListResultSchema = makeEffectRuntimeSchema(
  connectionModelsListResultEffectSchema,
);
export type ConnectionModelsListResult = InferRuntimeSchema<
  typeof connectionModelsListResultSchema
>;

export const detectedExecutorSchema = makeEffectRuntimeSchema(
  detectedExecutorEffectSchema,
);
export type DetectedExecutor = InferRuntimeSchema<
  typeof detectedExecutorSchema
>;
export const connectionDetectParametersSchema = makeEffectRuntimeSchema(
  connectionDetectParametersEffectSchema,
);
export type ConnectionDetectParameters = InferRuntimeSchema<
  typeof connectionDetectParametersSchema
>;
export const connectionDetectResultSchema = makeEffectRuntimeSchema(
  connectionDetectResultEffectSchema,
);
export type ConnectionDetectResult = InferRuntimeSchema<
  typeof connectionDetectResultSchema
>;
export const connectionSystemPreviewParametersSchema = makeEffectRuntimeSchema(
  connectionSystemPreviewParametersEffectSchema,
);
export type ConnectionSystemPreviewParameters = InferRuntimeSchema<
  typeof connectionSystemPreviewParametersSchema
>;
export const connectionSystemPreviewResultSchema = makeEffectRuntimeSchema(
  connectionSystemPreviewResultEffectSchema,
);
export type ConnectionSystemPreviewResult = InferRuntimeSchema<
  typeof connectionSystemPreviewResultSchema
>;
export const connectionSystemConfirmParametersSchema = makeEffectRuntimeSchema(
  connectionSystemConfirmParametersEffectSchema,
);
export type ConnectionSystemConfirmParameters = InferRuntimeSchema<
  typeof connectionSystemConfirmParametersSchema
>;
export const connectionSystemConfirmResultSchema = makeEffectRuntimeSchema(
  connectionSystemConfirmResultEffectSchema,
);
export type ConnectionSystemConfirmResult = InferRuntimeSchema<
  typeof connectionSystemConfirmResultSchema
>;
export const connectionUpkeepRefreshParametersSchema = makeEffectRuntimeSchema(
  connectionUpkeepRefreshParametersEffectSchema,
);
export type ConnectionUpkeepRefreshParameters = InferRuntimeSchema<
  typeof connectionUpkeepRefreshParametersSchema
>;
export const connectionUpkeepRefreshResultSchema = makeEffectRuntimeSchema(
  connectionUpkeepRefreshResultEffectSchema,
);
export type ConnectionUpkeepRefreshResult = InferRuntimeSchema<
  typeof connectionUpkeepRefreshResultSchema
>;
export const connectionUpkeepPreviewParametersSchema = makeEffectRuntimeSchema(
  connectionUpkeepPreviewParametersEffectSchema,
);
export type ConnectionUpkeepPreviewParameters = InferRuntimeSchema<
  typeof connectionUpkeepPreviewParametersSchema
>;
export const connectionUpkeepPreviewResultSchema = makeEffectRuntimeSchema(
  connectionUpkeepPreviewResultEffectSchema,
);
export type ConnectionUpkeepPreviewResult = InferRuntimeSchema<
  typeof connectionUpkeepPreviewResultSchema
>;
export const connectionUpkeepConfirmParametersSchema = makeEffectRuntimeSchema(
  connectionUpkeepConfirmParametersEffectSchema,
);
export type ConnectionUpkeepConfirmParameters = InferRuntimeSchema<
  typeof connectionUpkeepConfirmParametersSchema
>;
export const connectionUpkeepConfirmResultSchema = makeEffectRuntimeSchema(
  connectionUpkeepConfirmResultEffectSchema,
);
export type ConnectionUpkeepConfirmResult = InferRuntimeSchema<
  typeof connectionUpkeepConfirmResultSchema
>;
