import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";

import {
  admissionRefusedEffectSchema,
  nodeMemoryChangedEffectSchema,
  nodeStartedEffectSchema,
  nodeStoppingEffectSchema,
} from "./effect-schema.js";

export const nodeStartedSchema = makeEffectRuntimeSchema(
  nodeStartedEffectSchema,
);
export const nodeStoppingSchema = makeEffectRuntimeSchema(
  nodeStoppingEffectSchema,
);
export const admissionRefusedSchema = makeEffectRuntimeSchema(
  admissionRefusedEffectSchema,
);
export const nodeMemoryChangedSchema = makeEffectRuntimeSchema(
  nodeMemoryChangedEffectSchema,
);
