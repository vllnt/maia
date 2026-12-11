import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import { uiSpecEffectSchema } from "./effect-schema.js";

export const uiSpecSchema = makeEffectRuntimeSchema(uiSpecEffectSchema);
export type UiSpec = InferRuntimeSchema<typeof uiSpecSchema>;
