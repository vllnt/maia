import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  connectionExecutorsListParametersEffectSchema,
  connectionExecutorsListResultEffectSchema,
  connectionExecutorsShowParametersEffectSchema,
  connectionExecutorsShowResultEffectSchema,
  MAX_EXECUTOR_CONNECTIONS as maximumExecutorConnections,
  MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH as maximumUnavailableReasonLength,
} from "./effect-schema.js";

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
export const MAX_EXECUTOR_CONNECTIONS: number = maximumExecutorConnections;
export const MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH: number =
  maximumUnavailableReasonLength;
