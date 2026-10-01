import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  HOLD_ADMISSION_ERROR_CODE as admissionErrorCode,
  HOLD_SCHEMA_VERSION as schemaVersion,
  holdEffectSchema,
  holdListParametersEffectSchema,
  holdListResultEffectSchema,
  holdPlaceConfirmParametersEffectSchema,
  holdPlaceConfirmResultEffectSchema,
  holdPlacePreviewParametersEffectSchema,
  holdPlacePreviewResultEffectSchema,
  holdReleaseConfirmParametersEffectSchema,
  holdReleaseConfirmResultEffectSchema,
  holdReleasePreviewParametersEffectSchema,
  holdReleasePreviewResultEffectSchema,
  holdSessionEffectSchema,
  holdTargetEffectSchema,
  MAX_HOLD_PAGE_SIZE as maximumPageSize,
  MAX_HOLD_SESSIONS as maximumSessions,
  MAX_HOLD_TARGETS as maximumTargets,
} from "./effect-schema.js";

export const holdTargetSchema = makeEffectRuntimeSchema(holdTargetEffectSchema);
export type HoldTarget = InferRuntimeSchema<typeof holdTargetSchema>;
export const holdSchema = makeEffectRuntimeSchema(holdEffectSchema);
export type Hold = InferRuntimeSchema<typeof holdSchema>;
export const holdSessionSchema = makeEffectRuntimeSchema(
  holdSessionEffectSchema,
);
export type HoldSession = InferRuntimeSchema<typeof holdSessionSchema>;

export const holdListParametersSchema = makeEffectRuntimeSchema(
  holdListParametersEffectSchema,
);
export type HoldListParameters = InferRuntimeSchema<
  typeof holdListParametersSchema
>;
export const holdListResultSchema = makeEffectRuntimeSchema(
  holdListResultEffectSchema,
);
export type HoldListResult = InferRuntimeSchema<typeof holdListResultSchema>;
export const holdPlacePreviewParametersSchema = makeEffectRuntimeSchema(
  holdPlacePreviewParametersEffectSchema,
);
export type HoldPlacePreviewParameters = InferRuntimeSchema<
  typeof holdPlacePreviewParametersSchema
>;
export const holdPlacePreviewResultSchema = makeEffectRuntimeSchema(
  holdPlacePreviewResultEffectSchema,
);
export type HoldPlacePreviewResult = InferRuntimeSchema<
  typeof holdPlacePreviewResultSchema
>;
export const holdPlaceConfirmParametersSchema = makeEffectRuntimeSchema(
  holdPlaceConfirmParametersEffectSchema,
);
export type HoldPlaceConfirmParameters = InferRuntimeSchema<
  typeof holdPlaceConfirmParametersSchema
>;
export const holdPlaceConfirmResultSchema = makeEffectRuntimeSchema(
  holdPlaceConfirmResultEffectSchema,
);
export type HoldPlaceConfirmResult = InferRuntimeSchema<
  typeof holdPlaceConfirmResultSchema
>;
export const holdReleasePreviewParametersSchema = makeEffectRuntimeSchema(
  holdReleasePreviewParametersEffectSchema,
);
export type HoldReleasePreviewParameters = InferRuntimeSchema<
  typeof holdReleasePreviewParametersSchema
>;
export const holdReleasePreviewResultSchema = makeEffectRuntimeSchema(
  holdReleasePreviewResultEffectSchema,
);
export type HoldReleasePreviewResult = InferRuntimeSchema<
  typeof holdReleasePreviewResultSchema
>;
export const holdReleaseConfirmParametersSchema = makeEffectRuntimeSchema(
  holdReleaseConfirmParametersEffectSchema,
);
export type HoldReleaseConfirmParameters = InferRuntimeSchema<
  typeof holdReleaseConfirmParametersSchema
>;
export const holdReleaseConfirmResultSchema = makeEffectRuntimeSchema(
  holdReleaseConfirmResultEffectSchema,
);
export type HoldReleaseConfirmResult = InferRuntimeSchema<
  typeof holdReleaseConfirmResultSchema
>;

export const HOLD_ADMISSION_ERROR_CODE: "held" = admissionErrorCode;
export const HOLD_SCHEMA_VERSION: "maia.hold/v1" = schemaVersion;
export const MAX_HOLD_PAGE_SIZE: number = maximumPageSize;
export const MAX_HOLD_SESSIONS: number = maximumSessions;
export const MAX_HOLD_TARGETS: number = maximumTargets;
