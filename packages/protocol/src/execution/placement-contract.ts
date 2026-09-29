import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  attemptPlacementCreateParametersEffectSchema,
  attemptPlacementCreateResultEffectSchema,
  attemptPlacementEffectSchema,
  executionPlacementCreateParametersEffectSchema,
  executionPlacementCreateResultEffectSchema,
  executionPlacementEffectSchema,
  executionPlacementShowParametersEffectSchema,
  executionPlacementShowResultEffectSchema,
  sessionPlacementCreateParametersEffectSchema,
  sessionPlacementCreateResultEffectSchema,
  sessionPlacementEffectSchema,
} from "./placement-effect-schema.js";

export const sessionPlacementSchema = makeEffectRuntimeSchema(
  sessionPlacementEffectSchema,
);
export type SessionPlacement = InferRuntimeSchema<
  typeof sessionPlacementSchema
>;

export const attemptPlacementSchema = makeEffectRuntimeSchema(
  attemptPlacementEffectSchema,
);
export type AttemptPlacement = InferRuntimeSchema<
  typeof attemptPlacementSchema
>;

export const executionPlacementSchema = makeEffectRuntimeSchema(
  executionPlacementEffectSchema,
);
export type ExecutionPlacement = InferRuntimeSchema<
  typeof executionPlacementSchema
>;

export const executionPlacementCreateParametersSchema = makeEffectRuntimeSchema(
  executionPlacementCreateParametersEffectSchema,
);
export type ExecutionPlacementCreateParameters = InferRuntimeSchema<
  typeof executionPlacementCreateParametersSchema
>;

export const executionPlacementCreateResultSchema = makeEffectRuntimeSchema(
  executionPlacementCreateResultEffectSchema,
);
export type ExecutionPlacementCreateResult = InferRuntimeSchema<
  typeof executionPlacementCreateResultSchema
>;

export const executionPlacementShowParametersSchema = makeEffectRuntimeSchema(
  executionPlacementShowParametersEffectSchema,
);
export type ExecutionPlacementShowParameters = InferRuntimeSchema<
  typeof executionPlacementShowParametersSchema
>;

export const executionPlacementShowResultSchema = makeEffectRuntimeSchema(
  executionPlacementShowResultEffectSchema,
);
export type ExecutionPlacementShowResult = InferRuntimeSchema<
  typeof executionPlacementShowResultSchema
>;

export const sessionPlacementCreateParametersSchema = makeEffectRuntimeSchema(
  sessionPlacementCreateParametersEffectSchema,
);
export type SessionPlacementCreateParameters = InferRuntimeSchema<
  typeof sessionPlacementCreateParametersSchema
>;

export const attemptPlacementCreateParametersSchema = makeEffectRuntimeSchema(
  attemptPlacementCreateParametersEffectSchema,
);
export type AttemptPlacementCreateParameters = InferRuntimeSchema<
  typeof attemptPlacementCreateParametersSchema
>;

export const sessionPlacementCreateResultSchema = makeEffectRuntimeSchema(
  sessionPlacementCreateResultEffectSchema,
);
export type SessionPlacementCreateResult = InferRuntimeSchema<
  typeof sessionPlacementCreateResultSchema
>;

export const attemptPlacementCreateResultSchema = makeEffectRuntimeSchema(
  attemptPlacementCreateResultEffectSchema,
);
export type AttemptPlacementCreateResult = InferRuntimeSchema<
  typeof attemptPlacementCreateResultSchema
>;

export { EXECUTION_PLACEMENT_SCHEMA_VERSION } from "./placement-version.js";
