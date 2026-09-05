import type { InferRuntimeSchema } from "../runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema-effect.js";

import {
  voicePiRelayParametersEffectSchema,
  voicePiRelayPreviewParametersEffectSchema,
  voicePiRelayPreviewResultEffectSchema,
  voicePiRelayReconcileParametersEffectSchema,
  voicePiRelayReconcileResultEffectSchema,
  voicePiRelayResultEffectSchema,
} from "./effect-schema.js";

export const voicePiRelayPreviewParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayPreviewParametersEffectSchema,
);
export type VoicePiRelayPreviewParameters = InferRuntimeSchema<
  typeof voicePiRelayPreviewParametersSchema
>;

export const voicePiRelayParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayParametersEffectSchema,
);
export type VoicePiRelayParameters = InferRuntimeSchema<
  typeof voicePiRelayParametersSchema
>;

export const voicePiRelayReconcileParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayReconcileParametersEffectSchema,
);
export type VoicePiRelayReconcileParameters = InferRuntimeSchema<
  typeof voicePiRelayReconcileParametersSchema
>;

export const voicePiRelayPreviewResultSchema = makeEffectRuntimeSchema(
  voicePiRelayPreviewResultEffectSchema,
);
export type VoicePiRelayPreviewResult = InferRuntimeSchema<
  typeof voicePiRelayPreviewResultSchema
>;

export const voicePiRelayResultSchema = makeEffectRuntimeSchema(
  voicePiRelayResultEffectSchema,
);
export type VoicePiRelayResult = InferRuntimeSchema<
  typeof voicePiRelayResultSchema
>;

export const voicePiRelayReconcileResultSchema = makeEffectRuntimeSchema(
  voicePiRelayReconcileResultEffectSchema,
);
export type VoicePiRelayReconcileResult = InferRuntimeSchema<
  typeof voicePiRelayReconcileResultSchema
>;

export {
  MAX_VOICE_PI_RELAY_BODY_BYTES,
  VOICE_PI_RELAY_PROOF_TTL_MS,
} from "./policy.js";
export { VOICE_SCHEMA_VERSION } from "./version.js";
