import type { CommandReceipt } from "../command-receipt/index.js";
import {
  inputSchemaFor,
  makeEffectRuntimeSchema,
} from "../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../runtime-schema/index.js";

import {
  MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH as maximumAuthorNameLength,
  MAX_PROJECT_PAGE_BINDING_ROWS as maximumBindingRows,
  MAX_PROJECT_PAGE_BLOCKS as maximumBlocks,
  MAX_PROJECT_PAGE_EDITORS as maximumEditors,
  MAX_PROJECT_PAGE_MARKDOWN_BYTES as maximumMarkdownBytes,
  MAX_PROJECT_PAGE_PARENT_CHAIN as maximumParentChain,
  MAX_PROJECT_PAGES as maximumPages,
  MAX_PROJECT_PAGES_TOTAL as maximumPagesTotal,
  PAGE_BINDABLE_READS as bindableReads,
  PROJECT_PAGE_AGGREGATE_TYPE as aggregateType,
  PROJECT_PAGE_BLOCK_TYPES as blockTypes,
  PROJECT_PAGE_HOME_SLUG as homeSlug,
  PROJECT_PAGE_LIVE_VIEWS as liveViews,
  PROJECT_PAGE_ORDER_AGGREGATE_TYPE as orderAggregateType,
  PROJECT_PAGE_SCHEMA_VERSION as schemaVersion,
  projectPageActorEffectSchema,
  projectPageBlockAddOpEffectSchema,
  projectPageBlockContentEffectSchema,
  projectPageBlockDefinitionEffectSchema,
  projectPageBlockEffectSchema,
  projectPageBlockFieldsEffectSchema,
  projectPageBlockSetFieldsEffectSchema,
  projectPageBlockSetOpEffectSchema,
  projectPageEffectSchema,
  projectPageLayoutOpEffectSchema,
  projectPagePatchOpEffectSchema,
  projectPageSummaryEffectSchema,
} from "./model-effect-schema.js";
import {
  MAX_PROJECT_PAGE_HISTORY_PAGE as maximumHistoryPage,
  MAX_PROJECT_PAGE_PATCH_OPS as maximumPatchOps,
  PROJECT_PAGE_REVISION_CONFLICT as revisionConflict,
  PROJECT_PAGE_REVISION_OPERATIONS as revisionOperations,
  projectPageArchiveParametersEffectSchema,
  projectPageArchiveResultEffectSchema,
  projectPageBlockConflictEffectSchema,
  projectPageChangedEffectSchema,
  projectPageCreateParametersEffectSchema,
  projectPageCreateResultEffectSchema,
  projectPageHistoryEntryEffectSchema,
  projectPageHistoryParametersEffectSchema,
  projectPageHistoryResultEffectSchema,
  projectPageListParametersEffectSchema,
  projectPageListResultEffectSchema,
  projectPageLiveEffectSchema,
  projectPageMetricStateEffectSchema,
  projectPageMovedEffectSchema,
  projectPageMoveParametersEffectSchema,
  projectPageMoveResultEffectSchema,
  projectPagePatchParametersEffectSchema,
  projectPagePatchResultEffectSchema,
  projectPageRestoreParametersEffectSchema,
  projectPageRestoreResultEffectSchema,
  projectPageShowParametersEffectSchema,
  projectPageShowResultEffectSchema,
} from "./operation-effect-schema.js";

/**
 * Typed failures a Page client can branch on. `page_revision_conflict`: the
 * Page moved past the revision an archive or restore named (a patch answers
 * a conflict result instead, with the current blocks). `page_archived`: a
 * person or agent archived the Page; restore it to change it.
 * `page_home_required`: nobody archives the Home Page, reuses its slug or
 * moves it from first place.
 * `page_slug_taken`: another Page of the Project has the slug.
 * `page_block_id_taken`: the Page holds or once held a block with that id.
 * `page_limit_exceeded`: the Project or the Page holds its most Pages or
 * blocks.
 */
export const PROJECT_PAGE_ERROR_CODES = [
  "page_archived",
  "page_block_id_taken",
  "page_home_required",
  "page_limit_exceeded",
  "page_revision_conflict",
  "page_slug_taken",
] as const;
export type ProjectPageErrorCode = (typeof PROJECT_PAGE_ERROR_CODES)[number];

const make = makeEffectRuntimeSchema;

const named = namedRuntimeSchema;

export const projectPageBlockContentSchema = make(
  projectPageBlockContentEffectSchema,
);
/** A block's type and its body, typed per type. */
export type ProjectPageBlockContent = InferRuntimeSchema<
  typeof projectPageBlockContentSchema
>;
/** A block's id, purpose, keeper and editors. */
export const projectPageBlockFieldsSchema = make(
  projectPageBlockFieldsEffectSchema,
);
/** The fields of a `block.set` beside the block's content. */
export const projectPageBlockSetFieldsSchema = make(
  projectPageBlockSetFieldsEffectSchema,
);
export const projectPageActorSchema = make(projectPageActorEffectSchema);
export type ProjectPageActor = InferRuntimeSchema<
  typeof projectPageActorSchema
>;
export const projectPageSummarySchema = make(projectPageSummaryEffectSchema);
export type ProjectPageSummary = InferRuntimeSchema<
  typeof projectPageSummarySchema
>;

export type ProjectPageBlockDefinition = ProjectPageBlockContent &
  InferRuntimeSchema<typeof projectPageBlockFieldsSchema>;
export const projectPageBlockDefinitionSchema =
  named<ProjectPageBlockDefinition>()(
    make(projectPageBlockDefinitionEffectSchema),
  );
export type ProjectPageBlock = ProjectPageBlockDefinition & {
  readonly keeper: string;
  readonly revision: string;
};
export const projectPageBlockSchema = named<ProjectPageBlock>()(
  make(projectPageBlockEffectSchema),
);
export type ProjectPage = ProjectPageSummary & {
  readonly blocks: readonly ProjectPageBlock[];
};
export const projectPageSchema = named<ProjectPage>()(
  make(projectPageEffectSchema),
);

/** A move, an archive or a `page.set`. */
export const projectPageLayoutOpSchema = make(projectPageLayoutOpEffectSchema);
export type ProjectPageBlockSetOp = ProjectPageBlockContent &
  InferRuntimeSchema<typeof projectPageBlockSetFieldsSchema>;
export type ProjectPageBlockAddOp = {
  readonly after?: string | undefined;
  readonly before?: string | undefined;
  readonly block: ProjectPageBlockDefinition;
  readonly op: "block.add";
};
export type ProjectPagePatchOp =
  | InferRuntimeSchema<typeof projectPageLayoutOpSchema>
  | ProjectPageBlockAddOp
  | ProjectPageBlockSetOp;
export const projectPageBlockSetOpSchema = named<ProjectPageBlockSetOp>()(
  make(projectPageBlockSetOpEffectSchema),
);
export const projectPageBlockAddOpSchema = named<ProjectPageBlockAddOp>()(
  make(projectPageBlockAddOpEffectSchema),
);
export const projectPagePatchOpSchema = named<ProjectPagePatchOp>()(
  make(projectPagePatchOpEffectSchema),
);

export type ProjectPageBlockConflict = {
  readonly blockId: string;
  readonly changedBy?: ProjectPageActor | undefined;
  readonly current?: ProjectPageBlock | undefined;
  readonly diff: readonly string[];
  readonly expectedRevision: string;
};
export const projectPageBlockConflictSchema = named<ProjectPageBlockConflict>()(
  make(projectPageBlockConflictEffectSchema),
);
export const projectPageHistoryEntrySchema = make(
  projectPageHistoryEntryEffectSchema,
);
export type ProjectPageHistoryEntry = InferRuntimeSchema<
  typeof projectPageHistoryEntrySchema
>;

export const projectPageListParametersSchema = make(
  projectPageListParametersEffectSchema,
);
export type ProjectPageListParameters = InferRuntimeSchema<
  typeof projectPageListParametersSchema
>;
export type ProjectPageListResult = {
  readonly method: "project.page.list";
  readonly pages: readonly ProjectPageSummary[];
  readonly projectId: string;
};
export const projectPageListResultSchema = named<ProjectPageListResult>()(
  make(projectPageListResultEffectSchema),
);
export const projectPageShowParametersSchema = make(
  projectPageShowParametersEffectSchema,
);
export type ProjectPageShowParameters = InferRuntimeSchema<
  typeof projectPageShowParametersSchema
>;
/**
 * One `live` block as the Node evaluated it for the reader: the bound read's
 * result, or the Node error code that refused it.
 */
export const projectPageLiveSchema = make(projectPageLiveEffectSchema);
export type ProjectPageLive = InferRuntimeSchema<typeof projectPageLiveSchema>;
/** Whether a metric that declares `freshness` reads as stale now. */
export const projectPageMetricStateSchema = make(
  projectPageMetricStateEffectSchema,
);
export type ProjectPageMetricState = InferRuntimeSchema<
  typeof projectPageMetricStateSchema
>;
export type ProjectPageShowResult = {
  readonly live: Readonly<Record<string, ProjectPageLive>>;
  readonly method: "project.page.show";
  readonly metrics: Readonly<Record<string, ProjectPageMetricState>>;
  readonly page: ProjectPage;
  readonly schema: "maia.page/v1";
  readonly summary: string;
};
export const projectPageShowResultSchema = named<ProjectPageShowResult>()(
  make(projectPageShowResultEffectSchema),
);

export type ProjectPageCreateParameters = {
  readonly blocks?: readonly ProjectPageBlockDefinition[] | undefined;
  readonly commandId: string;
  readonly projectId: string;
  readonly purpose: string;
  readonly slug: string;
  readonly title: string;
};
export const projectPageCreateParametersSchema =
  named<ProjectPageCreateParameters>()(
    make(projectPageCreateParametersEffectSchema),
  );
export type ProjectPagePatchParameters = {
  readonly commandId: string;
  readonly expectedStructureRevision?: string | undefined;
  readonly ops: readonly ProjectPagePatchOp[];
  readonly pageId: string;
  readonly projectId: string;
};
export const projectPagePatchParametersSchema =
  named<ProjectPagePatchParameters>()(
    make(projectPagePatchParametersEffectSchema),
  );
export const projectPageArchiveParametersSchema = make(
  projectPageArchiveParametersEffectSchema,
);
export type ProjectPageArchiveParameters = InferRuntimeSchema<
  typeof projectPageArchiveParametersSchema
>;
export const projectPageMoveParametersSchema = make(
  projectPageMoveParametersEffectSchema,
);
export type ProjectPageMoveParameters = InferRuntimeSchema<
  typeof projectPageMoveParametersSchema
>;
export const projectPageRestoreParametersSchema = make(
  projectPageRestoreParametersEffectSchema,
);
export type ProjectPageRestoreParameters = InferRuntimeSchema<
  typeof projectPageRestoreParametersSchema
>;
export const projectPageHistoryParametersSchema = make(
  projectPageHistoryParametersEffectSchema,
);
export type ProjectPageHistoryParameters = InferRuntimeSchema<
  typeof projectPageHistoryParametersSchema
>;

/** What every write answers besides its record: the command, whether it replayed, and its receipt. */
type Written = {
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
};
type PageWritten<TMethod extends string> = Written & {
  readonly method: TMethod;
  readonly page: ProjectPage;
};
export type ProjectPageCreateResult = PageWritten<"project.page.create">;
export const projectPageCreateResultSchema = named<ProjectPageCreateResult>()(
  make(projectPageCreateResultEffectSchema),
);
export type ProjectPageArchiveResult = PageWritten<"project.page.archive">;
export const projectPageArchiveResultSchema = named<ProjectPageArchiveResult>()(
  make(projectPageArchiveResultEffectSchema),
);
export type ProjectPageRestoreResult = PageWritten<"project.page.restore">;
export const projectPageRestoreResultSchema = named<ProjectPageRestoreResult>()(
  make(projectPageRestoreResultEffectSchema),
);
export type ProjectPageMoveResult = Written & {
  readonly method: "project.page.move";
  readonly pageId: string;
  readonly pages: readonly ProjectPageSummary[];
  readonly projectId: string;
};
export const projectPageMoveResultSchema = named<ProjectPageMoveResult>()(
  make(projectPageMoveResultEffectSchema),
);
export type ProjectPagePatchResult =
  | (PageWritten<"project.page.patch"> & {
      readonly blockIds: readonly string[];
      readonly outcome: "applied";
    })
  | {
      readonly code: "page_revision_conflict";
      readonly conflicts: readonly ProjectPageBlockConflict[];
      readonly method: "project.page.patch";
      readonly outcome: "conflict";
      readonly pageId: string;
      readonly pageRevision: string;
      readonly structure?:
        undefined | { readonly current: string; readonly expected: string };
    };
export const projectPagePatchResultSchema = named<ProjectPagePatchResult>()(
  make(projectPagePatchResultEffectSchema),
);
export type ProjectPageHistoryResult = {
  readonly entries: readonly ProjectPageHistoryEntry[];
  readonly method: "project.page.history";
  readonly nextBeforeRevision?: string | undefined;
  readonly pageId: string;
};
export const projectPageHistoryResultSchema = named<ProjectPageHistoryResult>()(
  make(projectPageHistoryResultEffectSchema),
);
/** Every Page operation's result, as the Node answers it. */
export type ProjectPageOperationResult =
  | ProjectPageArchiveResult
  | ProjectPageCreateResult
  | ProjectPageHistoryResult
  | ProjectPageListResult
  | ProjectPageMoveResult
  | ProjectPagePatchResult
  | ProjectPageRestoreResult
  | ProjectPageShowResult;
export const projectPageChangedSchema = make(projectPageChangedEffectSchema);
export const projectPageMovedSchema = make(projectPageMovedEffectSchema);
export type ProjectPageMoved = InferRuntimeSchema<
  typeof projectPageMovedSchema
>;
export type ProjectPageChanged = InferRuntimeSchema<
  typeof projectPageChangedSchema
>;

/**
 * The published JSON Schema (draft-07) of a `maia.page/v1` document,
 * generated from the Page's runtime schema, so an agent or a tool outside
 * Maia validates a Page the way the Node does.
 */
export const projectPageJsonSchema = (): Readonly<Record<string, unknown>> => ({
  title: schemaVersion,
  ...inputSchemaFor(projectPageEffectSchema),
});

export const MAX_PROJECT_PAGES: number = maximumPages;
export const MAX_PROJECT_PAGES_TOTAL: number = maximumPagesTotal;
export const MAX_PROJECT_PAGE_BLOCKS: number = maximumBlocks;
/** The longest author name a read returns. */
export const MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH: number =
  maximumAuthorNameLength;
/** The rows one `live` block's bound read returns at most. */
export const MAX_PROJECT_PAGE_BINDING_ROWS: number = maximumBindingRows;
export const MAX_PROJECT_PAGE_EDITORS: number = maximumEditors;
export const MAX_PROJECT_PAGE_HISTORY_PAGE: number = maximumHistoryPage;
export const MAX_PROJECT_PAGE_MARKDOWN_BYTES: number = maximumMarkdownBytes;
export const MAX_PROJECT_PAGE_PATCH_OPS: number = maximumPatchOps;
/** The Sessions an actor's parent chain names, nearest parent first. */
export const MAX_PROJECT_PAGE_PARENT_CHAIN: number = maximumParentChain;
export const PAGE_BINDABLE_READS: readonly [
  "board.task.list",
  "goal.list",
  "goal.show",
  "inbox.list",
  "pr.status",
  "routine.list",
  "session.list",
] = bindableReads;
export const PROJECT_PAGE_AGGREGATE_TYPE: "project_page" = aggregateType;
export const PROJECT_PAGE_ORDER_AGGREGATE_TYPE: "project_page_order" =
  orderAggregateType;
export const PROJECT_PAGE_BLOCK_TYPES: readonly [
  "callout",
  "chart",
  "kv",
  "links",
  "live",
  "markdown",
  "metric",
  "status",
  "table",
] = blockTypes;
export const PROJECT_PAGE_HOME_SLUG: "home" = homeSlug;
export const PROJECT_PAGE_LIVE_VIEWS: readonly [
  "board",
  "goal",
  "inbox",
  "pull-requests",
  "routines",
  "sessions",
  "status",
  "table",
] = liveViews;
export const PROJECT_PAGE_REVISION_CONFLICT: "page_revision_conflict" =
  revisionConflict;
export const PROJECT_PAGE_REVISION_OPERATIONS: readonly [
  "project.create",
  "project.page.archive",
  "project.page.create",
  "project.page.patch",
  "project.page.restore",
] = revisionOperations;
export const PROJECT_PAGE_SCHEMA_VERSION: "maia.page/v1" = schemaVersion;
