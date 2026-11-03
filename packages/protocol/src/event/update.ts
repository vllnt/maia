import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";

import {
  updateDoneEffectSchema,
  updateRolledBackEffectSchema,
  updateStartedEffectSchema,
} from "./update-effect-schema.js";

export const updateStartedSchema = makeEffectRuntimeSchema(
  updateStartedEffectSchema,
);
export const updateDoneSchema = makeEffectRuntimeSchema(updateDoneEffectSchema);
export const updateRolledBackSchema = makeEffectRuntimeSchema(
  updateRolledBackEffectSchema,
);
