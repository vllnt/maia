import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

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
} from "./effect-schema.js";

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
export const connectionLoginCompleteParametersSchema = makeEffectRuntimeSchema(
  connectionLoginCompleteParametersEffectSchema,
);
export type ConnectionLoginCompleteParameters = InferRuntimeSchema<
  typeof connectionLoginCompleteParametersSchema
>;
export const connectionGatewayCreateParametersSchema = makeEffectRuntimeSchema(
  connectionGatewayCreateParametersEffectSchema,
);
export type ConnectionGatewayCreateParameters = InferRuntimeSchema<
  typeof connectionGatewayCreateParametersSchema
>;
export const connectionModelsListParametersSchema = makeEffectRuntimeSchema(
  connectionModelsListParametersEffectSchema,
);
export type ConnectionModelsListParameters = InferRuntimeSchema<
  typeof connectionModelsListParametersSchema
>;
export const CONNECTION_SCHEMA_VERSION: "maia.connection/v1" = schemaVersion;
export const MAX_CONNECTION_PAGE_SIZE: number = maximumPageSize;
export const MAX_CONNECTION_SESSIONS: number = maximumSessions;
export const MAX_CONNECTION_USAGE_WINDOWS: number = maximumUsageWindows;
/** Whether a name is one a Connection may take: a lower-case letter, then lower-case letters, digits and dashes. */
export const isConnectionName: (value: unknown) => boolean = connectionName;
