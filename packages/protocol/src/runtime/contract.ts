import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  runtimeProbeParametersEffectSchema,
  runtimeProbeResultEffectSchema,
} from "./effect-schema.js";

export const runtimeProbeParametersSchema = makeEffectRuntimeSchema(
  runtimeProbeParametersEffectSchema,
);
export type RuntimeProbeParameters = InferRuntimeSchema<
  typeof runtimeProbeParametersSchema
>;
export type PiRpcRuntimeProbeParameters = Extract<
  RuntimeProbeParameters,
  { readonly runtime: "pi-rpc" }
>;

export const runtimeProbeResultSchema = makeEffectRuntimeSchema(
  runtimeProbeResultEffectSchema,
);
export type RuntimeProbeResult = InferRuntimeSchema<
  typeof runtimeProbeResultSchema
>;
export type PiRpcRuntimeProbeResult = Extract<
  RuntimeProbeResult,
  { readonly adapter: "pi-rpc" }
>;

export { RUNTIME_PROBE_SCHEMA_VERSION } from "./version.js";
