import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";

import {
  sessionSetupCompletedEffectSchema,
  sessionTeardownCompletedEffectSchema,
} from "./effect-schema.js";

export const sessionSetupCompletedSchema = makeEffectRuntimeSchema(
  sessionSetupCompletedEffectSchema,
);

export const sessionTeardownCompletedSchema = makeEffectRuntimeSchema(
  sessionTeardownCompletedEffectSchema,
);
