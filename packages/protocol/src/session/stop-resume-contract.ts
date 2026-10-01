import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionResumeParametersEffectSchema,
  sessionResumeResultEffectSchema,
  sessionStopParametersEffectSchema,
  sessionStopResultEffectSchema,
} from "./effect-schema.js";

export const sessionStopParametersSchema = makeEffectRuntimeSchema(
  sessionStopParametersEffectSchema,
);

export type SessionStopParameters = InferRuntimeSchema<
  typeof sessionStopParametersSchema
>;

export const sessionStopResultSchema = makeEffectRuntimeSchema(
  sessionStopResultEffectSchema,
);

export type SessionStopResult = InferRuntimeSchema<
  typeof sessionStopResultSchema
>;

export const sessionResumeParametersSchema = makeEffectRuntimeSchema(
  sessionResumeParametersEffectSchema,
);

export type SessionResumeParameters = InferRuntimeSchema<
  typeof sessionResumeParametersSchema
>;

export const sessionResumeResultSchema = makeEffectRuntimeSchema(
  sessionResumeResultEffectSchema,
);

export type SessionResumeResult = InferRuntimeSchema<
  typeof sessionResumeResultSchema
>;
