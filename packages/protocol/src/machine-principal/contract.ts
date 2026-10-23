import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import { machinePrincipalEffectSchema } from "./effect-schema.js";

export const machinePrincipalSchema = makeEffectRuntimeSchema(
  machinePrincipalEffectSchema,
);
export type MachinePrincipal = InferRuntimeSchema<
  typeof machinePrincipalSchema
>;

export * from "./policy.js";
