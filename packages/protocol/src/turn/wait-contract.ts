import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  turnWaitParametersEffectSchema,
  turnWaitResultEffectSchema,
} from "./effect-schema.js";

export const turnWaitParametersSchema = makeEffectRuntimeSchema(
  turnWaitParametersEffectSchema,
);

export type TurnWaitParameters = InferRuntimeSchema<
  typeof turnWaitParametersSchema
>;

export const turnWaitResultSchema = makeEffectRuntimeSchema(
  turnWaitResultEffectSchema,
);

export type TurnWaitResult = InferRuntimeSchema<typeof turnWaitResultSchema>;
