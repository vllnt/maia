import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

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

export {
  MAX_PROVIDER_CREDENTIALS_PER_POOL,
  MAX_PROVIDER_POOL_LIST_RESULT_BYTES,
  MAX_PROVIDER_POOLS,
} from "./policy.js";
export { PROVIDER_SCHEMA_VERSION } from "./version.js";
