import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  CONNECTION_SCHEMA_VERSION as schemaVersion,
  connectionCapacitySetParametersEffectSchema,
  connectionCreateParametersEffectSchema,
  connectionEffectSchema,
  connectionExecutorEffectSchema,
  connectionListParametersEffectSchema,
  connectionLoginStartParametersEffectSchema,
  connectionShowParametersEffectSchema,
  connectionStateSetParametersEffectSchema,
  connectionUsageEffectSchema,
  connectionUsageShowParametersEffectSchema,
  MAX_CONNECTION_PAGE_SIZE as maximumPageSize,
  MAX_CONNECTION_SESSIONS as maximumSessions,
  MAX_CONNECTION_USAGE_WINDOWS as maximumUsageWindows,
} from "./effect-schema.js";
import {
  connectionCapacitySetResultEffectSchema,
  connectionCreateResultEffectSchema,
  connectionListResultEffectSchema,
  connectionLoginStartResultEffectSchema,
  connectionShowResultEffectSchema,
  connectionStateSetResultEffectSchema,
  connectionUsageShowResultEffectSchema,
} from "./result-effect-schema.js";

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

// Keep public declarations independent of the private Effect schema module.
export const CONNECTION_SCHEMA_VERSION: "maia.connection/v1" = schemaVersion;
export const MAX_CONNECTION_PAGE_SIZE: number = maximumPageSize;
export const MAX_CONNECTION_SESSIONS: number = maximumSessions;
export const MAX_CONNECTION_USAGE_WINDOWS: number = maximumUsageWindows;
