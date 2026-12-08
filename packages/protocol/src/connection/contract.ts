import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  connectionGrantEffectSchema,
  connectionGrantListParametersEffectSchema,
  connectionGrantListResultEffectSchema,
  connectionGrantSetConfirmParametersEffectSchema,
  connectionGrantSetConfirmResultEffectSchema,
  connectionGrantSetPreviewParametersEffectSchema,
  connectionGrantSetPreviewResultEffectSchema,
  connectionPoolEffectSchema,
  connectionPoolListParametersEffectSchema,
  connectionPoolListResultEffectSchema,
  connectionPoolSetConfirmParametersEffectSchema,
  connectionPoolSetConfirmResultEffectSchema,
  connectionPoolSetPreviewParametersEffectSchema,
  connectionPoolSetPreviewResultEffectSchema,
  connectionScopeEffectSchema,
  MAX_CONNECTION_POOL_MEMBERS as maximumPoolMembers,
} from "./access-effect-schema.js";
import {
  connectionExecutorsListParametersEffectSchema,
  connectionExecutorsListResultEffectSchema,
  connectionExecutorsShowParametersEffectSchema,
  connectionExecutorsShowResultEffectSchema,
  MAX_EXECUTOR_CONNECTIONS as maximumExecutorConnections,
  MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH as maximumUnavailableReasonLength,
} from "./executors-effect-schema.js";
import {
  connectionModelDisplayNameEffectSchema,
  connectionModelIdEffectSchema,
  isEndpointBaseUrl as endpointBaseUrl,
  isGatewayKeyEnvironment as gatewayKeyEnvironment,
  isLoopbackGatewayBaseUrl as loopbackGatewayBaseUrl,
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
  connectionLoginCompleteParametersEffectSchema,
  connectionLoginStartParametersEffectSchema,
  connectionModelsListParametersEffectSchema,
  connectionShowParametersEffectSchema,
  connectionStateSetParametersEffectSchema,
  connectionUsageEffectSchema,
  connectionUsageShowParametersEffectSchema,
  isConnectionName as connectionName,
  MAX_CONNECTION_PAGE_SIZE as maximumPageSize,
  MAX_CONNECTION_SESSIONS as maximumSessions,
  MAX_CONNECTION_USAGE_WINDOWS as maximumUsageWindows,
} from "./request-effect-schema.js";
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
export const connectionLoginCompleteParametersSchema = makeEffectRuntimeSchema(
  connectionLoginCompleteParametersEffectSchema,
);
export type ConnectionLoginCompleteParameters = InferRuntimeSchema<
  typeof connectionLoginCompleteParametersSchema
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

export const connectionExecutorsListParametersSchema = makeEffectRuntimeSchema(
  connectionExecutorsListParametersEffectSchema,
);
export type ConnectionExecutorsListParameters = InferRuntimeSchema<
  typeof connectionExecutorsListParametersSchema
>;
export const connectionExecutorsListResultSchema = makeEffectRuntimeSchema(
  connectionExecutorsListResultEffectSchema,
);
export type ConnectionExecutorsListResult = InferRuntimeSchema<
  typeof connectionExecutorsListResultSchema
>;
export const connectionExecutorsShowParametersSchema = makeEffectRuntimeSchema(
  connectionExecutorsShowParametersEffectSchema,
);
export type ConnectionExecutorsShowParameters = InferRuntimeSchema<
  typeof connectionExecutorsShowParametersSchema
>;
export const connectionExecutorsShowResultSchema = makeEffectRuntimeSchema(
  connectionExecutorsShowResultEffectSchema,
);
export type ConnectionExecutorsShowResult = InferRuntimeSchema<
  typeof connectionExecutorsShowResultSchema
>;

export const connectionScopeSchema = makeEffectRuntimeSchema(
  connectionScopeEffectSchema,
);
export type ConnectionScope = InferRuntimeSchema<typeof connectionScopeSchema>;
export const connectionGrantSchema = makeEffectRuntimeSchema(
  connectionGrantEffectSchema,
);
export type ConnectionGrant = InferRuntimeSchema<typeof connectionGrantSchema>;
export const connectionPoolSchema = makeEffectRuntimeSchema(
  connectionPoolEffectSchema,
);
export type ConnectionPool = InferRuntimeSchema<typeof connectionPoolSchema>;

export const connectionGrantListParametersSchema = makeEffectRuntimeSchema(
  connectionGrantListParametersEffectSchema,
);
export type ConnectionGrantListParameters = InferRuntimeSchema<
  typeof connectionGrantListParametersSchema
>;
export const connectionGrantListResultSchema = makeEffectRuntimeSchema(
  connectionGrantListResultEffectSchema,
);
export type ConnectionGrantListResult = InferRuntimeSchema<
  typeof connectionGrantListResultSchema
>;
export const connectionGrantSetPreviewParametersSchema =
  makeEffectRuntimeSchema(connectionGrantSetPreviewParametersEffectSchema);
export type ConnectionGrantSetPreviewParameters = InferRuntimeSchema<
  typeof connectionGrantSetPreviewParametersSchema
>;
export const connectionGrantSetPreviewResultSchema = makeEffectRuntimeSchema(
  connectionGrantSetPreviewResultEffectSchema,
);
export type ConnectionGrantSetPreviewResult = InferRuntimeSchema<
  typeof connectionGrantSetPreviewResultSchema
>;
export const connectionGrantSetConfirmParametersSchema =
  makeEffectRuntimeSchema(connectionGrantSetConfirmParametersEffectSchema);
export type ConnectionGrantSetConfirmParameters = InferRuntimeSchema<
  typeof connectionGrantSetConfirmParametersSchema
>;
export const connectionGrantSetConfirmResultSchema = makeEffectRuntimeSchema(
  connectionGrantSetConfirmResultEffectSchema,
);
export type ConnectionGrantSetConfirmResult = InferRuntimeSchema<
  typeof connectionGrantSetConfirmResultSchema
>;

export const connectionPoolListParametersSchema = makeEffectRuntimeSchema(
  connectionPoolListParametersEffectSchema,
);
export type ConnectionPoolListParameters = InferRuntimeSchema<
  typeof connectionPoolListParametersSchema
>;
export const connectionPoolListResultSchema = makeEffectRuntimeSchema(
  connectionPoolListResultEffectSchema,
);
export type ConnectionPoolListResult = InferRuntimeSchema<
  typeof connectionPoolListResultSchema
>;
export const connectionPoolSetPreviewParametersSchema = makeEffectRuntimeSchema(
  connectionPoolSetPreviewParametersEffectSchema,
);
export type ConnectionPoolSetPreviewParameters = InferRuntimeSchema<
  typeof connectionPoolSetPreviewParametersSchema
>;
export const connectionPoolSetPreviewResultSchema = makeEffectRuntimeSchema(
  connectionPoolSetPreviewResultEffectSchema,
);
export type ConnectionPoolSetPreviewResult = InferRuntimeSchema<
  typeof connectionPoolSetPreviewResultSchema
>;
export const connectionPoolSetConfirmParametersSchema = makeEffectRuntimeSchema(
  connectionPoolSetConfirmParametersEffectSchema,
);
export type ConnectionPoolSetConfirmParameters = InferRuntimeSchema<
  typeof connectionPoolSetConfirmParametersSchema
>;
export const connectionPoolSetConfirmResultSchema = makeEffectRuntimeSchema(
  connectionPoolSetConfirmResultEffectSchema,
);
export type ConnectionPoolSetConfirmResult = InferRuntimeSchema<
  typeof connectionPoolSetConfirmResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const MAX_CONNECTION_POOL_MEMBERS: number = maximumPoolMembers;
export const CONNECTION_SCHEMA_VERSION: "maia.connection/v1" = schemaVersion;
export const MAX_CONNECTION_PAGE_SIZE: number = maximumPageSize;
export const MAX_CONNECTION_SESSIONS: number = maximumSessions;
export const MAX_CONNECTION_USAGE_WINDOWS: number = maximumUsageWindows;
export const MAX_CONNECTION_MODELS: number = maximumModels;
export const MAX_EXECUTOR_CONNECTIONS: number = maximumExecutorConnections;
export const MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH: number =
  maximumUnavailableReasonLength;
export const MAX_GATEWAY_BASE_URL_LENGTH: number = maximumBaseUrlLength;
/** Whether a model endpoint's base URL is one Maia passes on; see `isEndpointBaseUrl` in the gateway schema. */
export const isEndpointBaseUrl: (value: string) => boolean = endpointBaseUrl;
/** Whether a gateway base URL is on the Node's own loopback; see `isLoopbackGatewayBaseUrl` in the gateway schema. */
export const isLoopbackGatewayBaseUrl: (value: string) => boolean =
  loopbackGatewayBaseUrl;
/** Whether a name is one a Connection may take: a lower-case letter, then lower-case letters, digits and dashes. */
export const isConnectionName: (value: unknown) => boolean = connectionName;
/** Whether a name is a Node variable a gateway's key may live in: `MAIA_GATEWAY_API_KEY` or one with an upper-case suffix. */
export const isGatewayKeyEnvironment: (value: unknown) => boolean =
  gatewayKeyEnvironment;
