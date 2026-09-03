import type { InferRuntimeSchema } from "../runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema-effect.js";

import {
  voicePiRelayParametersEffectSchema,
  voicePiRelayResultEffectSchema,
} from "./effect-schema.js";

export const voicePiRelayParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayParametersEffectSchema,
);
export type VoicePiRelayParameters = InferRuntimeSchema<
  typeof voicePiRelayParametersSchema
>;

export const voicePiRelayResultSchema = makeEffectRuntimeSchema(
  voicePiRelayResultEffectSchema,
);
export type VoicePiRelayResult = InferRuntimeSchema<
  typeof voicePiRelayResultSchema
>;

export { MAX_VOICE_PI_RELAY_BODY_BYTES } from "./policy.js";
export { VOICE_SCHEMA_VERSION } from "./version.js";
