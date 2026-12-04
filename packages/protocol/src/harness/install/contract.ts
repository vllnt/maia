import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  harnessInstallConfirmParametersEffectSchema,
  harnessInstallConfirmResultEffectSchema,
  harnessInstallPreviewParametersEffectSchema,
  harnessInstallPreviewResultEffectSchema,
  harnessUpdateConfirmParametersEffectSchema,
  harnessUpdateConfirmResultEffectSchema,
  harnessUpdatePreviewParametersEffectSchema,
  harnessUpdatePreviewResultEffectSchema,
} from "./effect-schema.js";

export const harnessInstallPreviewParametersSchema = makeEffectRuntimeSchema(
  harnessInstallPreviewParametersEffectSchema,
);
export type HarnessInstallPreviewParameters = InferRuntimeSchema<
  typeof harnessInstallPreviewParametersSchema
>;
export const harnessInstallPreviewResultSchema = makeEffectRuntimeSchema(
  harnessInstallPreviewResultEffectSchema,
);
export type HarnessInstallPreviewResult = InferRuntimeSchema<
  typeof harnessInstallPreviewResultSchema
>;
export const harnessInstallConfirmParametersSchema = makeEffectRuntimeSchema(
  harnessInstallConfirmParametersEffectSchema,
);
export type HarnessInstallConfirmParameters = InferRuntimeSchema<
  typeof harnessInstallConfirmParametersSchema
>;
export const harnessInstallConfirmResultSchema = makeEffectRuntimeSchema(
  harnessInstallConfirmResultEffectSchema,
);
export type HarnessInstallConfirmResult = InferRuntimeSchema<
  typeof harnessInstallConfirmResultSchema
>;

export const harnessUpdatePreviewParametersSchema = makeEffectRuntimeSchema(
  harnessUpdatePreviewParametersEffectSchema,
);
export type HarnessUpdatePreviewParameters = InferRuntimeSchema<
  typeof harnessUpdatePreviewParametersSchema
>;
export const harnessUpdatePreviewResultSchema = makeEffectRuntimeSchema(
  harnessUpdatePreviewResultEffectSchema,
);
export type HarnessUpdatePreviewResult = InferRuntimeSchema<
  typeof harnessUpdatePreviewResultSchema
>;
export const harnessUpdateConfirmParametersSchema = makeEffectRuntimeSchema(
  harnessUpdateConfirmParametersEffectSchema,
);
export type HarnessUpdateConfirmParameters = InferRuntimeSchema<
  typeof harnessUpdateConfirmParametersSchema
>;
export const harnessUpdateConfirmResultSchema = makeEffectRuntimeSchema(
  harnessUpdateConfirmResultEffectSchema,
);
export type HarnessUpdateConfirmResult = InferRuntimeSchema<
  typeof harnessUpdateConfirmResultSchema
>;

/** What a person sees before an install or update: the plan, or why there is none. */
export type HarnessChangePreview =
  HarnessInstallPreviewResult | HarnessUpdatePreviewResult;
/** Why the Node offers no install or update now. */
export type HarnessChangeBlockedReason = Extract<
  HarnessChangePreview,
  { readonly state: "blocked" }
>["reason"];
