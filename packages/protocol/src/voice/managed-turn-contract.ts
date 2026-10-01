import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  voiceManagedTurnConfirmParametersEffectSchema,
  voiceManagedTurnPreviewParametersEffectSchema,
  voiceManagedTurnPreviewResultEffectSchema,
} from "./managed-turn-effect-schema.js";

export const voiceManagedTurnPreviewParametersSchema = makeEffectRuntimeSchema(
  voiceManagedTurnPreviewParametersEffectSchema,
);

export type VoiceManagedTurnPreviewParameters = InferRuntimeSchema<
  typeof voiceManagedTurnPreviewParametersSchema
>;

export const voiceManagedTurnConfirmParametersSchema = makeEffectRuntimeSchema(
  voiceManagedTurnConfirmParametersEffectSchema,
);

export type VoiceManagedTurnConfirmParameters = InferRuntimeSchema<
  typeof voiceManagedTurnConfirmParametersSchema
>;

export const voiceManagedTurnPreviewResultSchema = makeEffectRuntimeSchema(
  voiceManagedTurnPreviewResultEffectSchema,
);

export type VoiceManagedTurnPreviewResult = InferRuntimeSchema<
  typeof voiceManagedTurnPreviewResultSchema
>;
