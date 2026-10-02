import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionObservationEffectSchema,
  sessionObserveParametersEffectSchema,
  sessionObserveResultEffectSchema,
} from "./observation-effect-schema.js";

export const sessionObserveParametersSchema = makeEffectRuntimeSchema(
  sessionObserveParametersEffectSchema,
);

export type SessionObserveParameters = InferRuntimeSchema<
  typeof sessionObserveParametersSchema
>;

export const sessionObservationSchema = makeEffectRuntimeSchema(
  sessionObservationEffectSchema,
);

export type SessionObservation = InferRuntimeSchema<
  typeof sessionObservationSchema
>;

export const sessionObserveResultSchema = makeEffectRuntimeSchema(
  sessionObserveResultEffectSchema,
);

export type SessionObserveResult = InferRuntimeSchema<
  typeof sessionObserveResultSchema
>;

export type SessionAttention = NonNullable<SessionObservation["attention"]>;
