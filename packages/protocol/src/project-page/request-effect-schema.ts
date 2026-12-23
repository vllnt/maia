import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  MAX_PROJECT_PAGE_BLOCKS,
  MAX_PROJECT_PAGE_EDITORS,
  PROJECT_PAGE_BLOCK_TYPES,
  projectPageBlockDefinitionEffectSchema,
  projectPageBlockIdEffectSchema,
  projectPagePatchOpEffectSchema,
  projectPagePurposeEffectSchema,
  projectPageRevisionEffectSchema,
  projectPageSlugEffectSchema,
  projectPageTitleEffectSchema,
} from "./model/effect-schema.js";

/** The changes one `project.page.patch` carries; one change at most names each block. */
export const MAX_PROJECT_PAGE_PATCH_OPS = 16;
/** History entries one `project.page.history` page reads back. */
export const MAX_PROJECT_PAGE_HISTORY_PAGE = 50;

const command = { commandId: id, projectId: id };

export const projectPageListParametersEffectSchema = Schema.Struct({
  /** Archived Pages too, after the active ones. */
  includeArchived: Schema.optional(Schema.Boolean),
  projectId: id,
});

/** One Page at its current revision, by id or by slug. */
export const projectPageShowParametersEffectSchema = Schema.Struct({
  pageId: Schema.optional(id),
  projectId: id,
  slug: Schema.optional(projectPageSlugEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => (value.pageId === undefined) !== (value.slug === undefined),
    { expected: "a page id or a slug, not both" },
  ),
);

export const projectPageCreateParametersEffectSchema = Schema.Struct({
  ...command,
  blocks: Schema.optional(
    Schema.Array(projectPageBlockDefinitionEffectSchema).check(
      Schema.isMaxLength(MAX_PROJECT_PAGE_BLOCKS),
      Schema.makeFilter(
        (blocks) => new Set(blocks.map(({ id }) => id)).size === blocks.length,
        { expected: "block ids unique within the Page" },
      ),
    ),
  ),
  purpose: projectPagePurposeEffectSchema,
  slug: projectPageSlugEffectSchema,
  title: projectPageTitleEffectSchema,
});

const namedBlocks = (
  ops: readonly (typeof projectPagePatchOpEffectSchema.Type)[],
): readonly string[] =>
  ops.flatMap((op) => {
    if (op.op === "page.set") return [];
    return op.op === "block.add" ? [op.block.id] : [op.blockId];
  });
const isStructural = (op: { readonly op: string }): boolean =>
  op.op === "block.add" || op.op === "block.move" || op.op === "page.set";

export const projectPagePatchParametersEffectSchema = Schema.Struct({
  ...command,
  /** Required when a change adds or moves a block or sets the Page's title or purpose. */
  expectedStructureRevision: Schema.optional(projectPageRevisionEffectSchema),
  ops: Schema.Array(projectPagePatchOpEffectSchema).check(
    Schema.isBetweenLength(1, MAX_PROJECT_PAGE_PATCH_OPS),
  ),
  pageId: id,
}).check(
  Schema.makeFilter(
    (value) => {
      const blocks = namedBlocks(value.ops);
      return new Set(blocks).size === blocks.length;
    },
    { expected: "each block named by one change at most" },
  ),
  Schema.makeFilter(
    (value) =>
      value.expectedStructureRevision !== undefined ||
      !value.ops.some(isStructural),
    { expected: "an expected structure revision for a structure change" },
  ),
);

const openObject = Schema.Record(Schema.String, Schema.Unknown);
const openText = Schema.String.check(Schema.isMaxLength(512));

/**
 * The input a Session's create tool lists: blocks stay open objects, since
 * the whole block union would cost every tool list kilobytes. `project.page.show`
 * returns blocks in the exact shape, and the Node checks each call against
 * `projectPageCreateParametersEffectSchema`.
 */
export const projectPageCreateToolInputEffectSchema = Schema.Struct({
  ...command,
  blocks: Schema.optional(
    Schema.Array(openObject).check(Schema.isMaxLength(MAX_PROJECT_PAGE_BLOCKS)),
  ),
  purpose: projectPagePurposeEffectSchema,
  slug: projectPageSlugEffectSchema,
  title: projectPageTitleEffectSchema,
});

/**
 * The input a Session's patch tool lists: every change's fields by name,
 * with an added block and a body left open. The Node checks each call
 * against `projectPagePatchParametersEffectSchema`.
 */
export const projectPagePatchToolInputEffectSchema = Schema.Struct({
  ...command,
  expectedStructureRevision: Schema.optional(projectPageRevisionEffectSchema),
  ops: Schema.Array(
    Schema.Struct({
      after: Schema.optional(projectPageBlockIdEffectSchema),
      before: Schema.optional(projectPageBlockIdEffectSchema),
      block: Schema.optional(openObject),
      blockId: Schema.optional(projectPageBlockIdEffectSchema),
      body: Schema.optional(openObject),
      editors: Schema.optional(
        Schema.Array(openText).check(
          Schema.isMaxLength(MAX_PROJECT_PAGE_EDITORS),
        ),
      ),
      expectedRevision: Schema.optional(projectPageRevisionEffectSchema),
      keeper: Schema.optional(openText),
      op: Schema.Literals([
        "block.add",
        "block.archive",
        "block.move",
        "block.set",
        "page.set",
      ]),
      purpose: Schema.optional(openText),
      title: Schema.optional(openText),
      type: Schema.optional(Schema.Literals(PROJECT_PAGE_BLOCK_TYPES)),
    }),
  ).check(Schema.isBetweenLength(1, MAX_PROJECT_PAGE_PATCH_OPS)),
  pageId: id,
});

export const projectPageArchiveParametersEffectSchema = Schema.Struct({
  ...command,
  expectedRevision: projectPageRevisionEffectSchema,
  pageId: id,
});
/**
 * Puts an active Page directly before or after another active Page of the
 * same Project. It changes the Project's order alone, never a Page revision;
 * another move undoes it.
 */
export const projectPageMoveParametersEffectSchema = Schema.Struct({
  ...command,
  after: Schema.optional(id),
  before: Schema.optional(id),
  pageId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.after === undefined) !== (value.before === undefined) &&
      (value.after ?? value.before) !== value.pageId,
    { expected: "exactly one other Page in before or after" },
  ),
);
/** A new revision equal to the Page at `toRevision`; nothing is rewritten. */
export const projectPageRestoreParametersEffectSchema = Schema.Struct({
  ...command,
  expectedRevision: projectPageRevisionEffectSchema,
  pageId: id,
  toRevision: projectPageRevisionEffectSchema,
});
export const projectPageHistoryParametersEffectSchema = Schema.Struct({
  /** Entries older than this revision; absent starts at the newest. */
  beforeRevision: Schema.optional(projectPageRevisionEffectSchema),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_PROJECT_PAGE_HISTORY_PAGE, minimum: 1 }),
    ),
  ),
  pageId: id,
  projectId: id,
});

const request = <TMethod extends string, TParameters extends Schema.Top>(
  method: TMethod,
  parameters: TParameters,
) => Schema.Struct({ method: Schema.Literal(method), parameters });

export const projectPageRequestEffectSchema = Schema.Union([
  request("project.page.archive", projectPageArchiveParametersEffectSchema),
  request("project.page.create", projectPageCreateParametersEffectSchema),
  request("project.page.history", projectPageHistoryParametersEffectSchema),
  request("project.page.list", projectPageListParametersEffectSchema),
  request("project.page.move", projectPageMoveParametersEffectSchema),
  request("project.page.patch", projectPagePatchParametersEffectSchema),
  request("project.page.restore", projectPageRestoreParametersEffectSchema),
  request("project.page.show", projectPageShowParametersEffectSchema),
]);
