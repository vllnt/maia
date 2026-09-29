import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  presentationCatalogParametersEffectSchema,
  presentationCatalogResultEffectSchema,
  presentationDirectoryParametersEffectSchema,
  presentationDirectoryResultEffectSchema,
  presentationSpecEffectSchema,
} from "./effect-schema.js";
import {
  presentationProjectListParametersEffectSchema,
  presentationProjectListResultEffectSchema,
  presentationProjectSpecEffectSchema,
} from "./project-list-effect-schema.js";
import {
  presentationSessionListParametersEffectSchema,
  presentationSessionListResultEffectSchema,
  presentationSessionSpecEffectSchema,
} from "./session-list-effect-schema.js";

export const presentationSessionListParametersSchema = makeEffectRuntimeSchema(
  presentationSessionListParametersEffectSchema,
);
export const presentationSessionListResultSchema = makeEffectRuntimeSchema(
  presentationSessionListResultEffectSchema,
);
export const presentationSessionSpecSchema = makeEffectRuntimeSchema(
  presentationSessionSpecEffectSchema,
);
export type PresentationSessionListParameters = InferRuntimeSchema<
  typeof presentationSessionListParametersSchema
>;
export type PresentationSessionListResult = InferRuntimeSchema<
  typeof presentationSessionListResultSchema
>;
export type PresentationSessionSpec = InferRuntimeSchema<
  typeof presentationSessionSpecSchema
>;

export const presentationProjectListParametersSchema = makeEffectRuntimeSchema(
  presentationProjectListParametersEffectSchema,
);
export const presentationProjectListResultSchema = makeEffectRuntimeSchema(
  presentationProjectListResultEffectSchema,
);
export const presentationProjectSpecSchema = makeEffectRuntimeSchema(
  presentationProjectSpecEffectSchema,
);
export type PresentationProjectListParameters = InferRuntimeSchema<
  typeof presentationProjectListParametersSchema
>;
export type PresentationProjectListResult = InferRuntimeSchema<
  typeof presentationProjectListResultSchema
>;
export type PresentationProjectSpec = InferRuntimeSchema<
  typeof presentationProjectSpecSchema
>;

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
