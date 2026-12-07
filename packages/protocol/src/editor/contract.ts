import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  editorEffectSchema,
  editorListParametersEffectSchema,
  editorListResultEffectSchema,
  editorOpenParametersEffectSchema,
  editorOpenResultEffectSchema,
} from "./effect-schema.js";

export const editorSchema = makeEffectRuntimeSchema(editorEffectSchema);
export type Editor = InferRuntimeSchema<typeof editorSchema>;

export const editorListParametersSchema = makeEffectRuntimeSchema(
  editorListParametersEffectSchema,
);
export type EditorListParameters = InferRuntimeSchema<
  typeof editorListParametersSchema
>;

export const editorListResultSchema = makeEffectRuntimeSchema(
  editorListResultEffectSchema,
);
export type EditorListResult = InferRuntimeSchema<
  typeof editorListResultSchema
>;

export const editorOpenParametersSchema = makeEffectRuntimeSchema(
  editorOpenParametersEffectSchema,
);
export type EditorOpenParameters = InferRuntimeSchema<
  typeof editorOpenParametersSchema
>;

export const editorOpenResultSchema = makeEffectRuntimeSchema(
  editorOpenResultEffectSchema,
);
export type EditorOpenResult = InferRuntimeSchema<
  typeof editorOpenResultSchema
>;
