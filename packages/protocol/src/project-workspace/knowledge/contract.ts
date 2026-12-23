import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  projectKnowledgeAddChunkParametersEffectSchema,
  projectKnowledgeAddChunkResultEffectSchema,
  projectKnowledgeAddCommitParametersEffectSchema,
  projectKnowledgeAddCommitResultEffectSchema,
  projectKnowledgeAddConfirmParametersEffectSchema,
  projectKnowledgeAddConfirmResultEffectSchema,
  projectKnowledgeAddPreviewParametersEffectSchema,
  projectKnowledgeAddPreviewResultEffectSchema,
  projectKnowledgeChangedEffectSchema,
  projectKnowledgeFileEffectSchema,
  projectKnowledgeListParametersEffectSchema,
  projectKnowledgeListResultEffectSchema,
  projectKnowledgeRemoveConfirmParametersEffectSchema,
  projectKnowledgeRemoveConfirmResultEffectSchema,
  projectKnowledgeRemovePreviewParametersEffectSchema,
  projectKnowledgeRemovePreviewResultEffectSchema,
  projectKnowledgeSearchParametersEffectSchema,
  projectKnowledgeSearchResultEffectSchema,
} from "./effect-schema.js";

export const projectKnowledgeFileSchema = makeEffectRuntimeSchema(
  projectKnowledgeFileEffectSchema,
);
export type ProjectKnowledgeFile = InferRuntimeSchema<
  typeof projectKnowledgeFileSchema
>;
export const projectKnowledgeListParametersSchema = makeEffectRuntimeSchema(
  projectKnowledgeListParametersEffectSchema,
);
export type ProjectKnowledgeListParameters = InferRuntimeSchema<
  typeof projectKnowledgeListParametersSchema
>;
export const projectKnowledgeListResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeListResultEffectSchema,
);
export type ProjectKnowledgeListResult = InferRuntimeSchema<
  typeof projectKnowledgeListResultSchema
>;
export const projectKnowledgeAddPreviewParametersSchema =
  makeEffectRuntimeSchema(projectKnowledgeAddPreviewParametersEffectSchema);
export type ProjectKnowledgeAddPreviewParameters = InferRuntimeSchema<
  typeof projectKnowledgeAddPreviewParametersSchema
>;
export const projectKnowledgeAddPreviewResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeAddPreviewResultEffectSchema,
);
export type ProjectKnowledgeAddPreviewResult = InferRuntimeSchema<
  typeof projectKnowledgeAddPreviewResultSchema
>;
export const projectKnowledgeAddConfirmParametersSchema =
  makeEffectRuntimeSchema(projectKnowledgeAddConfirmParametersEffectSchema);
export type ProjectKnowledgeAddConfirmParameters = InferRuntimeSchema<
  typeof projectKnowledgeAddConfirmParametersSchema
>;
export const projectKnowledgeAddConfirmResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeAddConfirmResultEffectSchema,
);
export type ProjectKnowledgeAddConfirmResult = InferRuntimeSchema<
  typeof projectKnowledgeAddConfirmResultSchema
>;
export const projectKnowledgeAddChunkParametersSchema = makeEffectRuntimeSchema(
  projectKnowledgeAddChunkParametersEffectSchema,
);
export type ProjectKnowledgeAddChunkParameters = InferRuntimeSchema<
  typeof projectKnowledgeAddChunkParametersSchema
>;
export const projectKnowledgeAddChunkResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeAddChunkResultEffectSchema,
);
export type ProjectKnowledgeAddChunkResult = InferRuntimeSchema<
  typeof projectKnowledgeAddChunkResultSchema
>;
export const projectKnowledgeAddCommitParametersSchema =
  makeEffectRuntimeSchema(projectKnowledgeAddCommitParametersEffectSchema);
export type ProjectKnowledgeAddCommitParameters = InferRuntimeSchema<
  typeof projectKnowledgeAddCommitParametersSchema
>;
export const projectKnowledgeAddCommitResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeAddCommitResultEffectSchema,
);
export type ProjectKnowledgeAddCommitResult = InferRuntimeSchema<
  typeof projectKnowledgeAddCommitResultSchema
>;
export const projectKnowledgeRemovePreviewParametersSchema =
  makeEffectRuntimeSchema(projectKnowledgeRemovePreviewParametersEffectSchema);
export type ProjectKnowledgeRemovePreviewParameters = InferRuntimeSchema<
  typeof projectKnowledgeRemovePreviewParametersSchema
>;
export const projectKnowledgeRemovePreviewResultSchema =
  makeEffectRuntimeSchema(projectKnowledgeRemovePreviewResultEffectSchema);
export type ProjectKnowledgeRemovePreviewResult = InferRuntimeSchema<
  typeof projectKnowledgeRemovePreviewResultSchema
>;
export const projectKnowledgeRemoveConfirmParametersSchema =
  makeEffectRuntimeSchema(projectKnowledgeRemoveConfirmParametersEffectSchema);
export type ProjectKnowledgeRemoveConfirmParameters = InferRuntimeSchema<
  typeof projectKnowledgeRemoveConfirmParametersSchema
>;
export const projectKnowledgeRemoveConfirmResultSchema =
  makeEffectRuntimeSchema(projectKnowledgeRemoveConfirmResultEffectSchema);
export type ProjectKnowledgeRemoveConfirmResult = InferRuntimeSchema<
  typeof projectKnowledgeRemoveConfirmResultSchema
>;
export const projectKnowledgeSearchParametersSchema = makeEffectRuntimeSchema(
  projectKnowledgeSearchParametersEffectSchema,
);
export type ProjectKnowledgeSearchParameters = InferRuntimeSchema<
  typeof projectKnowledgeSearchParametersSchema
>;
export const projectKnowledgeSearchResultSchema = makeEffectRuntimeSchema(
  projectKnowledgeSearchResultEffectSchema,
);
export type ProjectKnowledgeSearchResult = InferRuntimeSchema<
  typeof projectKnowledgeSearchResultSchema
>;
export const projectKnowledgeChangedSchema = makeEffectRuntimeSchema(
  projectKnowledgeChangedEffectSchema,
);
export type ProjectKnowledgeChanged = InferRuntimeSchema<
  typeof projectKnowledgeChangedSchema
>;
