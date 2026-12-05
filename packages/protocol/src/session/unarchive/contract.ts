import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  sessionUnarchiveParametersEffectSchema,
  sessionUnarchiveResultEffectSchema,
} from "./effect-schema.js";

export const sessionUnarchiveParametersSchema = makeEffectRuntimeSchema(
  sessionUnarchiveParametersEffectSchema,
);

export type SessionUnarchiveParameters = InferRuntimeSchema<
  typeof sessionUnarchiveParametersSchema
>;

export const sessionUnarchiveResultSchema = makeEffectRuntimeSchema(
  sessionUnarchiveResultEffectSchema,
);

export type SessionUnarchiveResult = InferRuntimeSchema<
  typeof sessionUnarchiveResultSchema
>;
