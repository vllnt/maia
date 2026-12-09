import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  triggerCancelParametersEffectSchema,
  triggerCancelResultEffectSchema,
  triggerChangedEffectSchema,
  triggerCreateParametersEffectSchema,
  triggerCreateResultEffectSchema,
  triggerEffectSchema,
  triggerFireEffectSchema,
  triggerListParametersEffectSchema,
  triggerListResultEffectSchema,
  triggerShowParametersEffectSchema,
  triggerShowResultEffectSchema,
} from "./effect-schema.js";

export const triggerSchema = makeEffectRuntimeSchema(triggerEffectSchema);
export type Trigger = InferRuntimeSchema<typeof triggerSchema>;

export const triggerFireSchema = makeEffectRuntimeSchema(
  triggerFireEffectSchema,
);
export type TriggerFire = InferRuntimeSchema<typeof triggerFireSchema>;

export const triggerChangedSchema = makeEffectRuntimeSchema(
  triggerChangedEffectSchema,
);
export type TriggerChanged = InferRuntimeSchema<typeof triggerChangedSchema>;

export const triggerCreateParametersSchema = makeEffectRuntimeSchema(
  triggerCreateParametersEffectSchema,
);
export type TriggerCreateParameters = InferRuntimeSchema<
  typeof triggerCreateParametersSchema
>;
export const triggerCreateResultSchema = makeEffectRuntimeSchema(
  triggerCreateResultEffectSchema,
);
export type TriggerCreateResult = InferRuntimeSchema<
  typeof triggerCreateResultSchema
>;

export const triggerListParametersSchema = makeEffectRuntimeSchema(
  triggerListParametersEffectSchema,
);
export type TriggerListParameters = InferRuntimeSchema<
  typeof triggerListParametersSchema
>;
export const triggerListResultSchema = makeEffectRuntimeSchema(
  triggerListResultEffectSchema,
);
export type TriggerListResult = InferRuntimeSchema<
  typeof triggerListResultSchema
>;

export const triggerShowParametersSchema = makeEffectRuntimeSchema(
  triggerShowParametersEffectSchema,
);
export type TriggerShowParameters = InferRuntimeSchema<
  typeof triggerShowParametersSchema
>;
export const triggerShowResultSchema = makeEffectRuntimeSchema(
  triggerShowResultEffectSchema,
);
export type TriggerShowResult = InferRuntimeSchema<
  typeof triggerShowResultSchema
>;

export const triggerCancelParametersSchema = makeEffectRuntimeSchema(
  triggerCancelParametersEffectSchema,
);
export type TriggerCancelParameters = InferRuntimeSchema<
  typeof triggerCancelParametersSchema
>;
export const triggerCancelResultSchema = makeEffectRuntimeSchema(
  triggerCancelResultEffectSchema,
);
export type TriggerCancelResult = InferRuntimeSchema<
  typeof triggerCancelResultSchema
>;
