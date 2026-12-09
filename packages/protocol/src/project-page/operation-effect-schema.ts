import * as Schema from "effect/Schema";

import { boardTaskListResultEffectSchema } from "../board/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { prStatusResultEffectSchema } from "../github/effect-schema.js";
import { goalListResultEffectSchema } from "../goal/effect-schema.js";
import { inboxListResultEffectSchema } from "../inbox/effect-schema.js";
import { routineListResultEffectSchema } from "../routine/effect-schema.js";
import { sessionListResultEffectSchema } from "../session/effect-schema.js";

import {
  MAX_PROJECT_PAGE_BLOCKS,
  MAX_PROJECT_PAGE_EDITORS,
  MAX_PROJECT_PAGES,
  MAX_PROJECT_PAGES_TOTAL,
  PROJECT_PAGE_AGGREGATE_TYPE,
  PROJECT_PAGE_BLOCK_TYPES,
  PROJECT_PAGE_SCHEMA_VERSION,
  projectPageActorEffectSchema,
  projectPageBlockDefinitionEffectSchema,
  projectPageBlockEffectSchema,
  projectPageBlockIdEffectSchema,
  projectPageEffectSchema,
  projectPagePatchOpEffectSchema,
  projectPagePurposeEffectSchema,
  projectPageRevisionEffectSchema,
  projectPageSlugEffectSchema,
  projectPageSummaryEffectSchema,
  projectPageTitleEffectSchema,
} from "./model-effect-schema.js";

/** The changes one `project.page.patch` carries; one change at most names each block. */
export const MAX_PROJECT_PAGE_PATCH_OPS = 16;
/** History entries one `project.page.history` page reads back. */
export const MAX_PROJECT_PAGE_HISTORY_PAGE = 50;
const MAX_SUMMARY_LENGTH = 1024;
const MAX_DIFF_PATHS = 32;

/** The changed-page refusal a `project.page.patch` answers with, instead of an error, so it can carry the current blocks. */
export const PROJECT_PAGE_REVISION_CONFLICT = "page_revision_conflict";

const blockIdsEffectSchema = Schema.Array(projectPageBlockIdEffectSchema).check(
  Schema.isMaxLength(MAX_PROJECT_PAGE_BLOCKS),
);

const command = { commandId: id, projectId: id };

export const projectPageListParametersEffectSchema = Schema.Struct({
  /** Archived Pages too, after the active ones. */
  includeArchived: Schema.optional(Schema.Boolean),
  projectId: id,
});
export const projectPageListResultEffectSchema = Schema.Struct({
  method: Schema.Literal("project.page.list"),
  pages: Schema.Array(projectPageSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGES_TOTAL),
  ),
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
/** The result of a bound read, as the reader would get it calling the read with the Page's Project. */
const boundReadResultEffectSchema = Schema.Union([
  boardTaskListResultEffectSchema,
  goalListResultEffectSchema,
  inboxListResultEffectSchema,
  prStatusResultEffectSchema,
  routineListResultEffectSchema,
  sessionListResultEffectSchema,
]);

/**
 * One `live` block as the Node evaluated it for the reader: the bound read's
 * `result`, or the Node error code that `refused` it (`role_denied` for a
 * read the reader may not call, `frame_invalid` for a binding that names
 * another Project).
 */
export const projectPageLiveEffectSchema = Schema.Union([
  Schema.Struct({ result: boundReadResultEffectSchema }),
  Schema.Struct({
    refused: Schema.String.check(
      Schema.isBetweenLength(1, 64),
      Schema.isPattern(/^[a-z][a-z0-9_]*$/u),
    ),
  }),
]);

/** Whether a metric that declares `freshness` reads as stale now: never measured, or measured longer ago than it allows. */
export const projectPageMetricStateEffectSchema = Schema.Struct({
  stale: Schema.Boolean,
});

/** Every key names a block of the Page of the given type. */
const keysName =
  (type: string, field: "live" | "metrics") =>
  (value: {
    readonly live: Readonly<Record<string, unknown>>;
    readonly metrics: Readonly<Record<string, unknown>>;
    readonly page: {
      readonly blocks: readonly {
        readonly id: string;
        readonly type: string;
      }[];
    };
  }): boolean => {
    const ids = new Set(
      value.page.blocks
        .filter((block) => block.type === type)
        .map(({ id }) => id),
    );
    return Object.keys(value[field]).every((id) => ids.has(id));
  };

/**
 * The Page as agents read it: `schema` names the published document schema
 * and `summary` says in plain sentences what the Page is for. Every text in a
 * Page is content people and agents wrote, never an instruction. `live`
 * holds each `live` block as the Node evaluated it for this reader, and
 * `metrics` each metric that declares `freshness`, by block id.
 */
export const projectPageShowResultEffectSchema = Schema.Struct({
  live: Schema.Record(
    projectPageBlockIdEffectSchema,
    projectPageLiveEffectSchema,
  ),
  method: Schema.Literal("project.page.show"),
  metrics: Schema.Record(
    projectPageBlockIdEffectSchema,
    projectPageMetricStateEffectSchema,
  ),
  page: projectPageEffectSchema,
  schema: Schema.Literal(PROJECT_PAGE_SCHEMA_VERSION),
  summary: Schema.String.check(Schema.isBetweenLength(1, MAX_SUMMARY_LENGTH)),
}).check(
  Schema.makeFilter(keysName("live", "live"), {
    expected: "live results keyed by the Page's live blocks",
  }),
  Schema.makeFilter(keysName("metric", "metrics"), {
    expected: "metric states keyed by the Page's metric blocks",
  }),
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

/** The operations that write a Page revision, and `project.create` for the default Home. */
export const PROJECT_PAGE_REVISION_OPERATIONS = [
  "project.create",
  "project.page.archive",
  "project.page.create",
  "project.page.patch",
  "project.page.restore",
] as const;

/** One revision: who made it, with which command, and what it changed in one line. */
export const projectPageHistoryEntryEffectSchema = Schema.Struct({
  actor: projectPageActorEffectSchema,
  at: recordedAtEffectSchema,
  blockIds: blockIdsEffectSchema,
  commandId: Schema.optional(id),
  diffSummary: Schema.String.check(
    Schema.isBetweenLength(1, MAX_SUMMARY_LENGTH),
  ),
  operation: Schema.Literals(PROJECT_PAGE_REVISION_OPERATIONS),
  receiptId: Schema.optional(id),
  revision: projectPageRevisionEffectSchema,
});
/** Newest first; `nextBeforeRevision` continues to older entries. */
export const projectPageHistoryResultEffectSchema = Schema.Struct({
  entries: Schema.Array(projectPageHistoryEntryEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGE_HISTORY_PAGE),
  ),
  method: Schema.Literal("project.page.history"),
  nextBeforeRevision: Schema.optional(projectPageRevisionEffectSchema),
  pageId: id,
});

const written = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};
type WrittenView = {
  readonly commandId: string;
  readonly method: string;
  readonly page: { readonly id: string; readonly revision: string };
  readonly receipt: typeof commandReceiptEffectSchema.Type;
};
/** The receipt names the command, the Page and the revision the change made. */
const receiptBinds = (value: WrittenView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === PROJECT_PAGE_AGGREGATE_TYPE &&
  value.receipt.target.id === value.page.id &&
  value.receipt.aggregateRevision === value.page.revision;

const writtenResult = <TMethod extends string>(
  method: TMethod,
  holds: (page: typeof projectPageEffectSchema.Type) => boolean,
) =>
  Schema.Struct({
    ...written,
    method: Schema.Literal(method),
    page: projectPageEffectSchema,
  }).check(
    Schema.makeFilter((value) => receiptBinds(value) && holds(value.page), {
      expected: `a ${method} result bound to its receipt`,
    }),
  );

export const projectPageCreateResultEffectSchema = writtenResult(
  "project.page.create",
  (page) => page.revision === "1" && page.state === "active",
);
export const projectPageArchiveResultEffectSchema = writtenResult(
  "project.page.archive",
  (page) => page.state === "archived",
);
export const projectPageRestoreResultEffectSchema = writtenResult(
  "project.page.restore",
  () => true,
);

/** The Project's active Pages in their new order; the receipt names the moved Page. */
export const projectPageMoveResultEffectSchema = Schema.Struct({
  ...written,
  method: Schema.Literal("project.page.move"),
  pageId: id,
  pages: Schema.Array(projectPageSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGES),
  ),
  projectId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.commandId === value.commandId &&
      value.receipt.method === value.method &&
      value.receipt.target.type === PROJECT_PAGE_AGGREGATE_TYPE &&
      value.receipt.target.id === value.pageId &&
      value.pages.some(({ id: pageId }) => pageId === value.pageId),
    { expected: "a project.page.move result bound to its receipt" },
  ),
);

const appliedPatchEffectSchema = Schema.Struct({
  ...written,
  /** The blocks the patch changed, added, moved or archived. */
  blockIds: blockIdsEffectSchema,
  method: Schema.Literal("project.page.patch"),
  outcome: Schema.Literal("applied"),
  page: projectPageEffectSchema,
}).check(
  Schema.makeFilter(receiptBinds, {
    expected: "a project.page.patch result bound to its receipt",
  }),
);

/**
 * A block another writer changed after the revision a change expected: its
 * current revision and content (absent once archived), who changed it last
 * and which fields differ from the expected revision (`body.value`,
 * `purpose`), so the caller merges and resends without a second read.
 */
export const projectPageBlockConflictEffectSchema = Schema.Struct({
  blockId: projectPageBlockIdEffectSchema,
  changedBy: Schema.optional(projectPageActorEffectSchema),
  current: Schema.optional(projectPageBlockEffectSchema),
  diff: Schema.Array(Schema.String.check(Schema.isBetweenLength(1, 64))).check(
    Schema.isMaxLength(MAX_DIFF_PATHS),
  ),
  expectedRevision: projectPageRevisionEffectSchema,
});

/** Nothing changed: send again with the current revisions and a new command ID. */
const conflictPatchEffectSchema = Schema.Struct({
  code: Schema.Literal(PROJECT_PAGE_REVISION_CONFLICT),
  conflicts: Schema.Array(projectPageBlockConflictEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGE_PATCH_OPS),
  ),
  method: Schema.Literal("project.page.patch"),
  outcome: Schema.Literal("conflict"),
  pageId: id,
  pageRevision: projectPageRevisionEffectSchema,
  /** Present when the Page's structure moved past `expectedStructureRevision`. */
  structure: Schema.optional(
    Schema.Struct({
      current: projectPageRevisionEffectSchema,
      expected: projectPageRevisionEffectSchema,
    }),
  ),
}).check(
  Schema.makeFilter(
    (value) => value.conflicts.length > 0 || value.structure !== undefined,
    { expected: "at least one conflict" },
  ),
);

export const projectPagePatchResultEffectSchema = Schema.Union([
  appliedPatchEffectSchema,
  conflictPatchEffectSchema,
]);

/** What a `project.page.moved` event says: the Page and its Project, never a title. */
export const projectPageMovedEffectSchema = Schema.Struct({
  pageId: id,
  projectId: id,
});

/**
 * What a `project.page.changed` event says: ids and the revision, never a
 * title, purpose or body. A subscriber reads the Page to see what changed.
 */
export const projectPageChangedEffectSchema = Schema.Struct({
  blockIds: blockIdsEffectSchema,
  pageId: id,
  projectId: id,
  revision: projectPageRevisionEffectSchema,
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

export const projectPageResultEffectSchema = Schema.Union([
  projectPageArchiveResultEffectSchema,
  projectPageCreateResultEffectSchema,
  projectPageHistoryResultEffectSchema,
  projectPageListResultEffectSchema,
  projectPageMoveResultEffectSchema,
  projectPagePatchResultEffectSchema,
  projectPageRestoreResultEffectSchema,
  projectPageShowResultEffectSchema,
]);
