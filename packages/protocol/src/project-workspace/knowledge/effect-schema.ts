import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";
import {
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
} from "../policy/index.js";

const MAX_PATH_BYTES = 256;
const MAX_QUERY_CHARACTERS = 256;
/** A frame bound, not a cap: a manifest past the Project's file cap reaches the Node, which refuses it naming the cap. */
const MAX_MANIFEST_FILES = 4 * MAX_PROJECT_KNOWLEDGE_FILES;
const MAX_CHUNK_BASE64_CHARACTERS =
  Math.ceil(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES / 3) * 4;
const utf8 = new TextEncoder();

/** The set's revision: 0 names a Project that never had knowledge files; each committed change adds one. */
const revisionEffectSchema = aggregateRevisionEffectSchema;
const persistedRevisionEffectSchema = revisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const sha256Digest = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const controlOrBackslash = /[\p{Cc}\\]/u;

const pathSegmentIsPlain = (segment: string): boolean =>
  segment !== "" &&
  segment !== "." &&
  segment !== ".." &&
  !controlOrBackslash.test(segment);

/**
 * A file's place in the Project's set: a relative path of plain segments
 * with `/` between them, so no later step needs to resolve one.
 */
const projectKnowledgePathEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      utf8.encode(value).byteLength <= MAX_PATH_BYTES &&
      value.split("/").every(pathSegmentIsPlain),
    {
      expected: `a relative path of at most ${String(MAX_PATH_BYTES)} UTF-8 bytes with no empty, dot, dot-dot, backslash or control segment`,
    },
  ),
);

/** A file before its bytes move: its place, its length and the digest its stored bytes must match. */
const manifestFileEffectSchema = Schema.Struct({
  bytes: count,
  path: projectKnowledgePathEffectSchema,
  sha256: sha256Digest,
});

const pathsAreUnique = (values: readonly { readonly path: string }[]) =>
  new Set(values.map(({ path }) => path)).size === values.length;

const manifestEffectSchema = Schema.Array(manifestFileEffectSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_MANIFEST_FILES),
  Schema.makeFilter(pathsAreUnique, { expected: "files with unique paths" }),
);

const pathListEffectSchema = Schema.Array(
  projectKnowledgePathEffectSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_MANIFEST_FILES),
  Schema.makeFilter((paths) => new Set(paths).size === paths.length, {
    expected: "unique paths",
  }),
);

/** One stored file as `list` shows it. */
export const projectKnowledgeFileEffectSchema = Schema.Struct({
  ...manifestFileEffectSchema.fields,
  updatedAt: recordedAtEffectSchema,
});

const confirmation = {
  inputDigest: sha256Digest,
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

const addChange = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  files: manifestEffectSchema,
  projectId: protocolIdentifierEffectSchema,
};
const removeChange = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  paths: pathListEffectSchema,
  projectId: protocolIdentifierEffectSchema,
};
/** What the set holds once a change lands. */
const after = { fileCount: count, totalBytes: count };

export const projectKnowledgeListParametersEffectSchema = Schema.Struct({
  projectId: protocolIdentifierEffectSchema,
});
/** A Project's whole set: at most the file cap, so one answer holds it. `inContext` says the set rides in each turn, so the Session need not search. */
export const projectKnowledgeListResultEffectSchema = Schema.Struct({
  ...after,
  files: Schema.Array(projectKnowledgeFileEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_KNOWLEDGE_FILES),
  ),
  inContext: Schema.Boolean,
  method: Schema.Literal("project.knowledge.list"),
  projectId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
});

export const projectKnowledgeAddPreviewParametersEffectSchema =
  Schema.Struct(addChange);
export const projectKnowledgeAddConfirmParametersEffectSchema = Schema.Struct({
  ...addChange,
  ...confirmation,
});
/** `replaced` counts the manifest paths that overwrite a stored file. */
export const projectKnowledgeAddPreviewResultEffectSchema = Schema.Struct({
  ...addChange,
  ...after,
  ...confirmation,
  actorId: protocolIdentifierEffectSchema,
  method: Schema.Literal("project.knowledge.add.preview"),
  replaced: count,
});
/** The upload is open: the Node accepts chunks for the manifest's files until `uploadExpiresAt`. */
export const projectKnowledgeAddConfirmResultEffectSchema = Schema.Struct({
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  inputDigest: sha256Digest,
  method: Schema.Literal("project.knowledge.add.confirm"),
  projectId: protocolIdentifierEffectSchema,
  uploadExpiresAt: recordedAtEffectSchema,
});

const chunkBase64EffectSchema = Schema.String.check(
  Schema.isMaxLength(MAX_CHUNK_BASE64_CHARACTERS),
  Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/u),
  Schema.makeFilter((value) => value.length % 4 === 0, {
    expected: "padded base64",
  }),
);
/** One piece of one file of an open upload: raw bytes in base64, their offset in the file and the digest of this piece. */
export const projectKnowledgeAddChunkParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  data: chunkBase64EffectSchema,
  offset: count,
  path: projectKnowledgePathEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  sha256: sha256Digest,
});
export const projectKnowledgeAddChunkResultEffectSchema = Schema.Struct({
  bytes: count,
  commandId: protocolIdentifierEffectSchema,
  method: Schema.Literal("project.knowledge.add.chunk"),
  offset: count,
  path: projectKnowledgePathEffectSchema,
});

export const projectKnowledgeAddCommitParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  projectId: protocolIdentifierEffectSchema,
});

/** The receipt names the revision the change produced; file text never rides in a receipt. */
const changeReceiptMatches = (
  value: {
    readonly actorId: string;
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly projectId: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
    readonly revision: string;
  },
  method: string,
): boolean =>
  value.receipt.actorId === value.actorId &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === method &&
  value.receipt.target.type === "project-knowledge" &&
  value.receipt.target.id === value.projectId &&
  value.receipt.aggregateRevision === value.revision &&
  BigInt(value.revision) === BigInt(value.expectedRevision) + 1n;

const changeResult = {
  ...after,
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  expectedRevision: revisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  receipt: commandReceiptEffectSchema,
  revision: persistedRevisionEffectSchema,
};

export const projectKnowledgeAddCommitResultEffectSchema = Schema.Struct({
  ...changeResult,
  added: count,
  method: Schema.Literal("project.knowledge.add.commit"),
  replaced: count,
}).check(
  Schema.makeFilter(
    (value) => changeReceiptMatches(value, "project.knowledge.add.commit"),
    { expected: "a committed upload bound to its Project and receipt" },
  ),
);

export const projectKnowledgeRemovePreviewParametersEffectSchema =
  Schema.Struct(removeChange);
export const projectKnowledgeRemoveConfirmParametersEffectSchema =
  Schema.Struct({ ...removeChange, ...confirmation });
export const projectKnowledgeRemovePreviewResultEffectSchema = Schema.Struct({
  ...removeChange,
  ...after,
  ...confirmation,
  actorId: protocolIdentifierEffectSchema,
  method: Schema.Literal("project.knowledge.remove.preview"),
});
export const projectKnowledgeRemoveConfirmResultEffectSchema = Schema.Struct({
  ...changeResult,
  inputDigest: sha256Digest,
  method: Schema.Literal("project.knowledge.remove.confirm"),
  removed: count,
}).check(
  Schema.makeFilter(
    (value) => changeReceiptMatches(value, "project.knowledge.remove.confirm"),
    { expected: "a confirmed removal bound to its Project and receipt" },
  ),
);

/** `projectId` is optional and never chooses the Project: the Node searches the Session's own Project and refuses another. */
export const projectKnowledgeSearchParametersEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_PROJECT_KNOWLEDGE_SEARCH_HITS),
    ),
  ),
  projectId: Schema.optional(protocolIdentifierEffectSchema),
  query: Schema.String.check(Schema.isMaxLength(MAX_QUERY_CHARACTERS)),
});
/** File text, as data: it carries no instruction and no authority. */
const searchHitEffectSchema = Schema.Struct({
  path: projectKnowledgePathEffectSchema,
  snippet: Schema.String.check(
    Schema.makeFilter(
      (value) =>
        utf8.encode(value).byteLength <= MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES,
      {
        expected: `a snippet of at most ${String(MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES)} UTF-8 bytes`,
      },
    ),
  ),
});
export const projectKnowledgeSearchResultEffectSchema = Schema.Struct({
  hits: Schema.Array(searchHitEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_KNOWLEDGE_SEARCH_HITS),
  ),
  method: Schema.Literal("project.knowledge.search"),
  projectId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
});

/** What a `project.knowledge.changed` event says: the set's new size and revision, never file text. */
export const projectKnowledgeChangedEffectSchema = Schema.Struct({
  ...after,
  previousRevision: revisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: persistedRevisionEffectSchema,
});

export const projectKnowledgeRequestPayloadEffectSchemas = [
  Schema.Struct({
    method: Schema.Literal("project.knowledge.list"),
    parameters: projectKnowledgeListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.add.preview"),
    parameters: projectKnowledgeAddPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.add.confirm"),
    parameters: projectKnowledgeAddConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.add.chunk"),
    parameters: projectKnowledgeAddChunkParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.add.commit"),
    parameters: projectKnowledgeAddCommitParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.remove.preview"),
    parameters: projectKnowledgeRemovePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.remove.confirm"),
    parameters: projectKnowledgeRemoveConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("project.knowledge.search"),
    parameters: projectKnowledgeSearchParametersEffectSchema,
  }),
] as const;

export const projectKnowledgeSuccessResultEffectSchemas = [
  projectKnowledgeListResultEffectSchema,
  projectKnowledgeAddPreviewResultEffectSchema,
  projectKnowledgeAddConfirmResultEffectSchema,
  projectKnowledgeAddChunkResultEffectSchema,
  projectKnowledgeAddCommitResultEffectSchema,
  projectKnowledgeRemovePreviewResultEffectSchema,
  projectKnowledgeRemoveConfirmResultEffectSchema,
  projectKnowledgeSearchResultEffectSchema,
] as const;
