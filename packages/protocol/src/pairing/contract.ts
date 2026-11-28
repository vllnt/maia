import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  pairingConfirmParametersEffectSchema,
  pairingConfirmResultEffectSchema,
  pairingPreviewParametersEffectSchema,
  pairingPreviewResultEffectSchema,
  pairingRedeemParametersEffectSchema,
  pairingRedeemResultEffectSchema,
  pairingShowResultEffectSchema,
} from "./effect-schema.js";

/** The change stream of one pairing: a paired device or its unused code. */
export const PAIRING_AGGREGATE_TYPE = "pairing";

export const pairingPreviewParametersSchema = makeEffectRuntimeSchema(
  pairingPreviewParametersEffectSchema,
);
export type PairingPreviewParameters = InferRuntimeSchema<
  typeof pairingPreviewParametersSchema
>;

export const pairingPreviewResultSchema = makeEffectRuntimeSchema(
  pairingPreviewResultEffectSchema,
);
export type PairingPreviewResult = InferRuntimeSchema<
  typeof pairingPreviewResultSchema
>;

export const pairingConfirmParametersSchema = makeEffectRuntimeSchema(
  pairingConfirmParametersEffectSchema,
);
export type PairingConfirmParameters = InferRuntimeSchema<
  typeof pairingConfirmParametersSchema
>;

export const pairingConfirmResultSchema = makeEffectRuntimeSchema(
  pairingConfirmResultEffectSchema,
);
export type PairingConfirmResult = InferRuntimeSchema<
  typeof pairingConfirmResultSchema
>;

export const pairingRedeemParametersSchema = makeEffectRuntimeSchema(
  pairingRedeemParametersEffectSchema,
);
export type PairingRedeemParameters = InferRuntimeSchema<
  typeof pairingRedeemParametersSchema
>;

export const pairingRedeemResultSchema = makeEffectRuntimeSchema(
  pairingRedeemResultEffectSchema,
);
export type PairingRedeemResult = InferRuntimeSchema<
  typeof pairingRedeemResultSchema
>;

export const pairingShowResultSchema = makeEffectRuntimeSchema(
  pairingShowResultEffectSchema,
);
export type PairingShowResult = InferRuntimeSchema<
  typeof pairingShowResultSchema
>;
