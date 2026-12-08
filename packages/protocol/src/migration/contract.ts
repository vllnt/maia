import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  migrationPlanCheckParametersEffectSchema,
  migrationPlanCheckResultEffectSchema,
} from "./effect-schema.js";

export const migrationPlanCheckParametersSchema = makeEffectRuntimeSchema(
  migrationPlanCheckParametersEffectSchema,
);
export type MigrationPlanCheckParameters = InferRuntimeSchema<
  typeof migrationPlanCheckParametersSchema
>;
export type MigrationPlanCheckItem =
  MigrationPlanCheckParameters["items"][number];

export const migrationPlanCheckResultSchema = makeEffectRuntimeSchema(
  migrationPlanCheckResultEffectSchema,
);
export type MigrationPlanCheckResult = InferRuntimeSchema<
  typeof migrationPlanCheckResultSchema
>;
export type MigrationPlanForecast = MigrationPlanCheckResult["items"][number];
