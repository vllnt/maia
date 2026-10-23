import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  connectionModelDisplayNameEffectSchema,
  connectionModelIdEffectSchema,
  MAX_CONNECTION_MODELS as maximumModels,
  MAX_GATEWAY_BASE_URL_LENGTH as maximumBaseUrlLength,
} from "./gateway-effect-schema.js";
import {
  CONNECTION_SCHEMA_VERSION as schemaVersion,
  connectionCapacitySetParametersEffectSchema,
  connectionCreateParametersEffectSchema,
  connectionEffectSchema,
  connectionExecutorEffectSchema,
  connectionGatewayCreateParametersEffectSchema,
  connectionListParametersEffectSchema,
  connectionLoginStartParametersEffectSchema,
  connectionModelsListParametersEffectSchema,
  connectionShowParametersEffectSchema,
  connectionStateSetParametersEffectSchema,
  connectionUsageEffectSchema,
  connectionUsageShowParametersEffectSchema,
  MAX_CONNECTION_PAGE_SIZE as maximumPageSize,
  MAX_CONNECTION_SESSIONS as maximumSessions,
  MAX_CONNECTION_USAGE_WINDOWS as maximumUsageWindows,
} from "./request-effect-schema.js";
import {
  connectionCapacitySetResultEffectSchema,
  connectionCreateResultEffectSchema,
  connectionGatewayCreateResultEffectSchema,
  connectionListResultEffectSchema,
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

export const connectionExecutorSchema = makeEffectRuntimeSchema(
  connectionExecutorEffectSchema,
);
export type ConnectionExecutor = InferRuntimeSchema<
  typeof connectionExecutorSchema
>;
export const connectionSchema = makeEffectRuntimeSchema(connectionEffectSchema);
export type Connection = InferRuntimeSchema<typeof connectionSchema>;
export const connectionUsageSchema = makeEffectRuntimeSchema(
  connectionUsageEffectSchema,
);
export type ConnectionUsage = InferRuntimeSchema<typeof connectionUsageSchema>;

export const connectionCreateParametersSchema = makeEffectRuntimeSchema(
  connectionCreateParametersEffectSchema,
);
export type ConnectionCreateParameters = InferRuntimeSchema<
  typeof connectionCreateParametersSchema
>;
export const connectionListParametersSchema = makeEffectRuntimeSchema(
  connectionListParametersEffectSchema,
);
export type ConnectionListParameters = InferRuntimeSchema<
  typeof connectionListParametersSchema
>;
export const connectionShowParametersSchema = makeEffectRuntimeSchema(
  connectionShowParametersEffectSchema,
);
export type ConnectionShowParameters = InferRuntimeSchema<
  typeof connectionShowParametersSchema
>;
export const connectionStateSetParametersSchema = makeEffectRuntimeSchema(
  connectionStateSetParametersEffectSchema,
);
export type ConnectionStateSetParameters = InferRuntimeSchema<
  typeof connectionStateSetParametersSchema
>;

export const connectionCapacitySetParametersSchema = makeEffectRuntimeSchema(
  connectionCapacitySetParametersEffectSchema,
);
export type ConnectionCapacitySetParameters = InferRuntimeSchema<
  typeof connectionCapacitySetParametersSchema
>;

export const connectionUsageShowParametersSchema = makeEffectRuntimeSchema(
  connectionUsageShowParametersEffectSchema,
);
export type ConnectionUsageShowParameters = InferRuntimeSchema<
  typeof connectionUsageShowParametersSchema
>;
export const connectionLoginStartParametersSchema = makeEffectRuntimeSchema(
  connectionLoginStartParametersEffectSchema,
);
export type ConnectionLoginStartParameters = InferRuntimeSchema<
  typeof connectionLoginStartParametersSchema
>;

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

export const connectionModelDisplayNameSchema = makeEffectRuntimeSchema(
  connectionModelDisplayNameEffectSchema,
);
export type ConnectionModelDisplayName = InferRuntimeSchema<
  typeof connectionModelDisplayNameSchema
>;
export const connectionModelIdSchema = makeEffectRuntimeSchema(
  connectionModelIdEffectSchema,
);
export type ConnectionModelId = InferRuntimeSchema<
  typeof connectionModelIdSchema
>;

export const connectionGatewayCreateParametersSchema = makeEffectRuntimeSchema(
  connectionGatewayCreateParametersEffectSchema,
);
export type ConnectionGatewayCreateParameters = InferRuntimeSchema<
  typeof connectionGatewayCreateParametersSchema
>;
export const connectionGatewayCreateResultSchema = makeEffectRuntimeSchema(
  connectionGatewayCreateResultEffectSchema,
);
export type ConnectionGatewayCreateResult = InferRuntimeSchema<
  typeof connectionGatewayCreateResultSchema
>;

export const connectionModelsListParametersSchema = makeEffectRuntimeSchema(
  connectionModelsListParametersEffectSchema,
);
export type ConnectionModelsListParameters = InferRuntimeSchema<
  typeof connectionModelsListParametersSchema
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

// Keep public declarations independent of the private Effect schema module.
export const CONNECTION_SCHEMA_VERSION: "maia.connection/v1" = schemaVersion;
export const MAX_CONNECTION_PAGE_SIZE: number = maximumPageSize;
export const MAX_CONNECTION_SESSIONS: number = maximumSessions;
export const MAX_CONNECTION_USAGE_WINDOWS: number = maximumUsageWindows;
export const MAX_CONNECTION_MODELS: number = maximumModels;
export const MAX_GATEWAY_BASE_URL_LENGTH: number = maximumBaseUrlLength;
