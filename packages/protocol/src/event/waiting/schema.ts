import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";

import {
  approvalRequestedEffectSchema,
  approvalResolvedEffectSchema,
  interactionChangedEffectSchema,
} from "./effect-schema.js";

export const approvalRequestedSchema = makeEffectRuntimeSchema(
  approvalRequestedEffectSchema,
);
export const approvalResolvedSchema = makeEffectRuntimeSchema(
  approvalResolvedEffectSchema,
);
export const interactionChangedSchema = makeEffectRuntimeSchema(
  interactionChangedEffectSchema,
);
