import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  EDITOR_AGGREGATE_TYPE,
  EDITOR_SOURCES,
  EDITOR_TARGET_KINDS,
  isEditorPath,
  MAX_EDITOR_LABEL_LENGTH,
  MAX_EDITOR_LINE,
  MAX_EDITORS,
} from "./policy.js";

const pathEffectSchema = Schema.String.check(
  Schema.makeFilter(isEditorPath, {
    expected:
      "a relative path inside the worktree, with no empty, `.` or `..` part",
  }),
);

const editorNameFields = {
  id,
  label: Schema.String.check(
    Schema.isBetweenLength(1, MAX_EDITOR_LABEL_LENGTH),
  ),
};

/** An editor the Node can open a folder or a file in. */
export const editorEffectSchema = Schema.Struct({
  ...editorNameFields,
  /** False for a configured command the Node cannot find. */
  available: Schema.Boolean,
  source: Schema.Literals(EDITOR_SOURCES),
});

/** No parameters: an empty object, and no other key. */
export const editorListParametersEffectSchema = Schema.Record(
  Schema.String,
  Schema.Never,
);

export const editorListResultEffectSchema = Schema.Struct({
  /** The editor `editor.open` uses when it names none. */
  defaultEditorId: Schema.optional(id),
  editors: Schema.Array(editorEffectSchema).check(
    Schema.isMaxLength(MAX_EDITORS),
  ),
  method: Schema.Literal("editor.list"),
});

/**
 * Opens a Session's worktree, or a Project's folder, in an editor on the
 * Node's machine; with `path`, one file in it, at `line` when the editor
 * takes one. It names one of `sessionId` and `projectId`, never both.
 */
export const editorOpenParametersEffectSchema = Schema.Struct({
  commandId: id,
  editorId: Schema.optional(id),
  line: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_EDITOR_LINE, minimum: 1 }),
    ),
  ),
  path: Schema.optional(pathEffectSchema),
  projectId: Schema.optional(id),
  sessionId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.sessionId === undefined) !== (value.projectId === undefined) &&
      (value.line === undefined || value.path !== undefined),
    { expected: "one of sessionId and projectId, and a line only with a path" },
  ),
);

export const editorOpenResultEffectSchema = Schema.Struct({
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  editor: Schema.Struct(editorNameFields),
  method: Schema.Literal("editor.open"),
  path: Schema.optional(pathEffectSchema),
  receipt: commandReceiptEffectSchema,
  target: Schema.Struct({ id, kind: Schema.Literals(EDITOR_TARGET_KINDS) }),
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === EDITOR_AGGREGATE_TYPE &&
      value.receipt.target.id === value.target.id,
    { expected: "a result bound to its receipt on the opened target" },
  ),
);

export const editorRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("editor.list"),
    parameters: editorListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("editor.open"),
    parameters: editorOpenParametersEffectSchema,
  }),
]);

export const editorResultEffectSchema = Schema.Union([
  editorListResultEffectSchema,
  editorOpenResultEffectSchema,
]);
