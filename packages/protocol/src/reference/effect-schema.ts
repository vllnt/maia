import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  MAX_REFERENCE_CANDIDATES,
  MAX_REFERENCE_LENGTH,
  MAX_REFERENCE_PATH_BYTES,
  REFERENCE_DEFAULT_KINDS,
  REFERENCE_KINDS,
} from "./policy.js";

const utf8 = new TextEncoder();
const kindEffectSchema = Schema.Literals(REFERENCE_KINDS);

/** What a person typed: an ID, an ID prefix, a name or a title. */
const referenceTextEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_REFERENCE_LENGTH),
  Schema.makeFilter((value) => !hasControlCharacter(value), {
    expected: "a one-line reference",
  }),
);

/** The caller's absolute working directory, for the default Project or Workspace. */
const absolutePathEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.startsWith("/") &&
      !hasControlCharacter(value) &&
      utf8.encode(value).byteLength <= MAX_REFERENCE_PATH_BYTES,
    { expected: "an absolute path of at most 4096 bytes" },
  ),
);

const defaultKinds: ReadonlySet<string> = new Set(REFERENCE_DEFAULT_KINDS);
/** The kinds a Project narrows. */
const scopedKinds: ReadonlySet<string> = new Set(["session", "workspace"]);

/**
 * Resolve `reference` (a full ID, a unique ID prefix or a unique name) to one
 * resource of `kind`, within `projectId` for a Session or Workspace. Without
 * `reference`, resolve the default Project or Workspace: the registered
 * checkout or repository containing `path`, else the selected Workspace.
 */
export const referenceResolveParametersEffectSchema = Schema.Struct({
  kind: kindEffectSchema,
  path: Schema.optional(absolutePathEffectSchema),
  projectId: Schema.optional(protocolIdentifierEffectSchema),
  reference: Schema.optional(referenceTextEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.reference === undefined
        ? defaultKinds.has(value.kind) && value.projectId === undefined
        : value.path === undefined &&
          (value.projectId === undefined || scopedKinds.has(value.kind)),
    {
      expected:
        "a reference (narrowed to a Project only for a session or workspace), or no reference and an optional path for a project or workspace",
    },
  ),
);

const labelEffectSchema = Schema.String.check(Schema.isBetweenLength(1, 256));

const candidateEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  label: Schema.optional(labelEffectSchema),
});

/**
 * How the Node found the resource: the exact ID, a prefix, a name or title,
 * the folder at `path` or the selected Workspace.
 */
const matchEffectSchema = Schema.Literals([
  "id",
  "prefix",
  "name",
  "path",
  "selection",
]);

const resolvedEffectSchema = Schema.Struct({
  id: protocolIdentifierEffectSchema,
  kind: kindEffectSchema,
  label: Schema.optional(labelEffectSchema),
  match: matchEffectSchema,
  method: Schema.Literal("reference.resolve"),
  outcome: Schema.Literal("resolved"),
  /** The Project of a resolved Workspace or Session. */
  projectId: Schema.optional(protocolIdentifierEffectSchema),
});

/** More than one resource matched; the Node never guesses. */
const ambiguousEffectSchema = Schema.Struct({
  candidates: Schema.Array(candidateEffectSchema).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(MAX_REFERENCE_CANDIDATES),
  ),
  kind: kindEffectSchema,
  method: Schema.Literal("reference.resolve"),
  outcome: Schema.Literal("ambiguous"),
});

export const referenceResolveResultEffectSchema = Schema.Union([
  resolvedEffectSchema,
  ambiguousEffectSchema,
]);

export const referenceRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("reference.resolve"),
  parameters: referenceResolveParametersEffectSchema,
});

export const referenceResultEffectSchema = referenceResolveResultEffectSchema;
