import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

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
export type VoicePiRelayPreviewParameters = ReturnType<
  typeof voicePiRelayPreviewParametersSchema.parse
>;

export const voicePiRelayParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayParametersEffectSchema,
);
export type VoicePiRelayParameters = ReturnType<
  typeof voicePiRelayParametersSchema.parse
>;

export const voicePiRelayReconcileParametersSchema = makeEffectRuntimeSchema(
  voicePiRelayReconcileParametersEffectSchema,
);
export type VoicePiRelayReconcileParameters = ReturnType<
  typeof voicePiRelayReconcileParametersSchema.parse
>;

export const voicePiRelayPreviewResultSchema = makeEffectRuntimeSchema(
  voicePiRelayPreviewResultEffectSchema,
);
export type VoicePiRelayPreviewResult = ReturnType<
  typeof voicePiRelayPreviewResultSchema.parse
>;

export const voicePiRelayResultSchema = makeEffectRuntimeSchema(
  voicePiRelayResultEffectSchema,
);
export type VoicePiRelayResult = ReturnType<
  typeof voicePiRelayResultSchema.parse
>;

export const voicePiRelayReconcileResultSchema = makeEffectRuntimeSchema(
  voicePiRelayReconcileResultEffectSchema,
);
export type VoicePiRelayReconcileResult = ReturnType<
  typeof voicePiRelayReconcileResultSchema.parse
>;
