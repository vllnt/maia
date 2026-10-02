import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  providerPoolListParametersEffectSchema,
  providerPoolListResultEffectSchema,
  providerPoolSummaryEffectSchema,
} from "./effect-schema.js";

export const providerPoolSummarySchema = makeEffectRuntimeSchema(
  providerPoolSummaryEffectSchema,
);
export type ProviderPoolSummary = InferRuntimeSchema<
  typeof providerPoolSummarySchema
>;

export const providerPoolListParametersSchema = makeEffectRuntimeSchema(
  providerPoolListParametersEffectSchema,
);
export type ProviderPoolListParameters = InferRuntimeSchema<
  typeof providerPoolListParametersSchema
>;

export const providerPoolListResultSchema = makeEffectRuntimeSchema(
  providerPoolListResultEffectSchema,
);
export type ProviderPoolListResult = InferRuntimeSchema<
  typeof providerPoolListResultSchema
>;

export { MAX_PROVIDER_POOLS } from "./policy.js";
export { PROVIDER_SCHEMA_VERSION } from "./version.js";
