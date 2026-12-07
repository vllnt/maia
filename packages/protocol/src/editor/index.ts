export {
  type Editor,
  type EditorListParameters,
  editorListParametersSchema,
  type EditorListResult,
  editorListResultSchema,
  type EditorOpenParameters,
  editorOpenParametersSchema,
  type EditorOpenResult,
  editorOpenResultSchema,
  editorSchema,
} from "./contract.js";
export { EDITOR_FEATURE } from "./feature.js";
export {
  EDITOR_AGGREGATE_TYPE,
  EDITOR_SOURCES,
  EDITOR_TARGET_KINDS,
  type EditorSource,
  type EditorTargetKind,
  isEditorId,
  isEditorPath,
  MAX_EDITOR_LABEL_LENGTH,
  MAX_EDITOR_LINE,
  MAX_EDITOR_PATH_LENGTH,
  MAX_EDITORS,
} from "./policy.js";
