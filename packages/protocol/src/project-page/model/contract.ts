import {
  inputSchemaFor,
  makeEffectRuntimeSchema,
} from "../../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../../runtime-schema/index.js";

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
} from "./effect-schema.js";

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
export const MAX_PROJECT_PAGE_MARKDOWN_BYTES: number = maximumMarkdownBytes;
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
export const PROJECT_PAGE_SCHEMA_VERSION: "maia.page/v1" = schemaVersion;
