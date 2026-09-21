import type { InferRuntimeSchema } from "../runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema-effect.js";

import {
  presentationCatalogParametersEffectSchema,
  presentationCatalogResultEffectSchema,
  presentationDirectoryParametersEffectSchema,
  presentationDirectoryResultEffectSchema,
  presentationSpecEffectSchema,
} from "./effect-schema.js";

export const presentationCatalogParametersSchema = makeEffectRuntimeSchema(
  presentationCatalogParametersEffectSchema,
);
export const presentationCatalogResultSchema = makeEffectRuntimeSchema(
  presentationCatalogResultEffectSchema,
);
export const presentationDirectoryParametersSchema = makeEffectRuntimeSchema(
  presentationDirectoryParametersEffectSchema,
);
export const presentationDirectoryResultSchema = makeEffectRuntimeSchema(
  presentationDirectoryResultEffectSchema,
);
export const presentationSpecSchema = makeEffectRuntimeSchema(
  presentationSpecEffectSchema,
);
export type PresentationCatalogParameters = InferRuntimeSchema<
  typeof presentationCatalogParametersSchema
>;
export type PresentationCatalogResult = InferRuntimeSchema<
  typeof presentationCatalogResultSchema
>;
export type PresentationDirectoryParameters = InferRuntimeSchema<
  typeof presentationDirectoryParametersSchema
>;
export type PresentationDirectoryResult = InferRuntimeSchema<
  typeof presentationDirectoryResultSchema
>;
export type PresentationSpec = InferRuntimeSchema<
  typeof presentationSpecSchema
>;
