import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  voicePiRelayParametersEffectSchema,
  voicePiRelayPreviewParametersEffectSchema,
  voicePiRelayPreviewResultEffectSchema,
  voicePiRelayReconcileParametersEffectSchema,
  voicePiRelayReconcileResultEffectSchema,
  voicePiRelayResultEffectSchema,
} from "./relay-effect-schema.js";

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
