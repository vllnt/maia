import * as Schema from "effect/Schema";

import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";

import {
  line,
  MAX_PROJECT_PAGE_BINDING_ROWS,
  MAX_PROJECT_PAGE_BLOCKS,
  MAX_PROJECT_PAGE_EDITORS,
  MAX_PROJECT_PAGE_MARKDOWN_BYTES,
  MAX_PROJECT_PAGE_PURPOSE_LENGTH,
  MAX_PROJECT_PAGE_TITLE_LENGTH,
  MAX_PROJECT_PAGES_TOTAL,
  PAGE_BINDABLE_READS,
  PROJECT_PAGE_LIVE_VIEWS,
  PROJECT_PAGE_SCHEMA_VERSION,
  projectPageActorEffectSchema,
  projectPageBlockIdEffectSchema,
  projectPageGrantEffectSchema,
  projectPagePurposeEffectSchema,
  projectPageRevisionEffectSchema,
  projectPageSlugEffectSchema,
  projectPageTitleEffectSchema,
} from "./field-effect-schema.js";

const MAX_PROJECT_PAGE_ITEMS = 20;
const MAX_PROJECT_PAGE_TABLE_COLUMNS = 12;
const MAX_PROJECT_PAGE_TABLE_ROWS = 50;
const MAX_TEXT_LENGTH = 512;
const MAX_LINK_LENGTH = 512;
const MAX_UNIT_LENGTH = 32;
const MAX_STATE_FILTER_LENGTH = 32;

/** The series a `chart` draws and the points each series holds. */
const MAX_PROJECT_PAGE_CHART_SERIES = 4;
const MAX_PROJECT_PAGE_CHART_POINTS = 60;
/** The points a `metric` sparkline holds, oldest first. */
const MAX_PROJECT_PAGE_SPARKLINE_POINTS = 32;

const utf8 = new TextEncoder();

/** An `http` or `https` address the app opens as a link. */
const linkEffectSchema = Schema.String.check(
  Schema.isBetweenLength(8, MAX_LINK_LENGTH),
  Schema.isPattern(/^https?:\/\/[^\s\p{Cc}]+$/u),
);

const toneEffectSchema = Schema.Literals(["green", "yellow", "red", "gray"]);

/**
 * Who may change a block beside its keeper: a Session whose Agent or own id
 * one grant names changes its content, never its keeper or editors.
 */
const editorsEffectSchema = Schema.Array(projectPageGrantEffectSchema).check(
  Schema.isMaxLength(MAX_PROJECT_PAGE_EDITORS),
);

const markdownBody = Schema.Struct({
  text: Schema.String.check(
    Schema.isBetweenLength(1, MAX_PROJECT_PAGE_MARKDOWN_BYTES),
    Schema.makeFilter(
      (value) =>
        utf8.encode(value).byteLength <= MAX_PROJECT_PAGE_MARKDOWN_BYTES &&
        !value.includes("\0"),
      {
        expected: `markdown of at most ${String(MAX_PROJECT_PAGE_MARKDOWN_BYTES)} UTF-8 bytes without NUL`,
      },
    ),
  ),
});
const statusBody = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      detail: Schema.optional(line(MAX_TEXT_LENGTH)),
      label: line(MAX_PROJECT_PAGE_TITLE_LENGTH),
      link: Schema.optional(linkEffectSchema),
      tone: toneEffectSchema,
    }),
  ).check(Schema.isMaxLength(MAX_PROJECT_PAGE_ITEMS)),
});
const cellEffectSchema = Schema.Union([
  Schema.String.check(Schema.isMaxLength(MAX_TEXT_LENGTH)),
  Schema.Finite,
]);
const tableBody = Schema.Struct({
  columns: Schema.Array(
    Schema.Struct({
      key: Schema.String.check(
        Schema.isBetweenLength(1, 64),
        Schema.isPattern(/^[a-z][a-zA-Z0-9_]*$/u),
      ),
      label: line(64),
      type: Schema.Literals(["link", "number", "status", "text"]),
    }),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_PROJECT_PAGE_TABLE_COLUMNS),
  ),
  rows: Schema.Array(
    Schema.Array(cellEffectSchema).check(
      Schema.isMaxLength(MAX_PROJECT_PAGE_TABLE_COLUMNS),
    ),
  ).check(Schema.isMaxLength(MAX_PROJECT_PAGE_TABLE_ROWS)),
}).check(
  Schema.makeFilter(
    (table) => table.rows.every((row) => row.length === table.columns.length),
    { expected: "one cell per column in every row" },
  ),
);
/**
 * A value an agent keeps current. `freshness` is an ISO 8601 duration such
 * as `PT6H`; a value older than it reads as stale (P4). A metric never
 * measured has no `value` and no `measuredAt`.
 */
const metricBody = Schema.Struct({
  freshness: Schema.optional(
    Schema.String.check(
      Schema.isBetweenLength(3, 32),
      Schema.isPattern(
        /^P(?!$)(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+S)?)?$/u,
      ),
    ),
  ),
  measuredAt: Schema.optional(recordedAtEffectSchema),
  source: Schema.optional(line(MAX_PROJECT_PAGE_PURPOSE_LENGTH)),
  sparkline: Schema.optional(
    Schema.Array(Schema.Finite).check(
      Schema.isMaxLength(MAX_PROJECT_PAGE_SPARKLINE_POINTS),
    ),
  ),
  tone: Schema.optional(toneEffectSchema),
  unit: Schema.optional(line(MAX_UNIT_LENGTH)),
  value: Schema.optional(Schema.Finite),
}).check(
  Schema.makeFilter(
    (metric) =>
      (metric.value === undefined) === (metric.measuredAt === undefined),
    { expected: "a value together with the time it was measured" },
  ),
);
/** A notice above the Page's other blocks: a blocker, a release or a warning. */
const calloutBody = Schema.Struct({
  text: line(MAX_TEXT_LENGTH),
  title: Schema.optional(line(MAX_PROJECT_PAGE_TITLE_LENGTH)),
  tone: Schema.Literals(["danger", "info", "ok", "warn"]),
});
/** Named values in a short list: environments, owners, versions. */
const kvBody = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ key: line(64), value: line(MAX_TEXT_LENGTH) }),
  ).check(Schema.isBetweenLength(1, MAX_PROJECT_PAGE_ITEMS)),
});
/**
 * A stored series of numbers the app draws as lines or bars. `summary` says
 * in one sentence what the chart shows; text clients print it.
 */
const chartBody = Schema.Struct({
  kind: Schema.Literals(["bar", "line"]),
  labels: Schema.optional(
    Schema.Array(line(MAX_UNIT_LENGTH)).check(
      Schema.isMaxLength(MAX_PROJECT_PAGE_CHART_POINTS),
    ),
  ),
  series: Schema.Array(
    Schema.Struct({
      label: line(64),
      points: Schema.Array(Schema.Finite).check(
        Schema.isBetweenLength(1, MAX_PROJECT_PAGE_CHART_POINTS),
      ),
    }),
  ).check(Schema.isBetweenLength(1, MAX_PROJECT_PAGE_CHART_SERIES)),
  summary: line(MAX_PROJECT_PAGE_PURPOSE_LENGTH),
  unit: Schema.optional(line(MAX_UNIT_LENGTH)),
});
const linksBody = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      label: line(MAX_PROJECT_PAGE_TITLE_LENGTH),
      url: linkEffectSchema,
    }),
  ).check(Schema.isMaxLength(MAX_PROJECT_PAGE_ITEMS)),
});
/**
 * A bound read: the operation, the filters it may take and the view that
 * renders its rows. The Node adds the Page's Project; `projectId` may name
 * it, and the Node refuses a block that names another. A binding names no
 * Workspace or Session, so the schema refuses any other scope.
 */
const liveBody = Schema.Struct({
  operation: Schema.Literals(PAGE_BINDABLE_READS),
  params: Schema.optional(
    Schema.Struct({
      limit: Schema.optional(
        Schema.Int.check(
          Schema.isBetween({
            maximum: MAX_PROJECT_PAGE_BINDING_ROWS,
            minimum: 1,
          }),
        ),
      ),
      projectId: Schema.optional(id),
      state: Schema.optional(
        Schema.String.check(
          Schema.isBetweenLength(1, MAX_STATE_FILTER_LENGTH),
          Schema.isPattern(/^[a-z][a-z_-]*$/u),
        ),
      ),
    }),
  ),
  view: Schema.Literals(PROJECT_PAGE_LIVE_VIEWS),
});

const content = <TType extends string, TBody extends Schema.Top>(
  type: TType,
  body: TBody,
) => ({ body, type: Schema.Literal(type) });

/** One member per block type, each with `fields` beside its typed body; a block never changes its type. */
const perType = <TFields extends Schema.Struct.Fields>(fields: TFields) =>
  Schema.Union([
    Schema.Struct({ ...fields, ...content("callout", calloutBody) }),
    Schema.Struct({ ...fields, ...content("chart", chartBody) }),
    Schema.Struct({ ...fields, ...content("kv", kvBody) }),
    Schema.Struct({ ...fields, ...content("links", linksBody) }),
    Schema.Struct({ ...fields, ...content("live", liveBody) }),
    Schema.Struct({ ...fields, ...content("markdown", markdownBody) }),
    Schema.Struct({ ...fields, ...content("metric", metricBody) }),
    Schema.Struct({ ...fields, ...content("status", statusBody) }),
    Schema.Struct({ ...fields, ...content("table", tableBody) }),
  ]);

/** A block's type and its body, as `block.set` writes them. */
export const projectPageBlockContentEffectSchema = perType({});

/**
 * A caller may leave a new block's keeper out: the Node then names the
 * writer, the Session itself (`session:<id>`) or the person. A stored block
 * always has one.
 */
const definitionFields = {
  editors: Schema.optional(editorsEffectSchema),
  id: projectPageBlockIdEffectSchema,
  keeper: Schema.optional(projectPageGrantEffectSchema),
  purpose: projectPagePurposeEffectSchema,
};

/** A block's fields beside its content: id, purpose, keeper and editors. */
export const projectPageBlockFieldsEffectSchema =
  Schema.Struct(definitionFields);

/** What a caller writes to add a block: its id, purpose, keeper, editors and content. */
export const projectPageBlockDefinitionEffectSchema = perType(definitionFields);

/** A stored block: its definition, its keeper and the revision every change to it compares. */
export const projectPageBlockEffectSchema = perType({
  ...definitionFields,
  keeper: projectPageGrantEffectSchema,
  revision: projectPageRevisionEffectSchema,
});

const pageFields = {
  createdAt: recordedAtEffectSchema,
  id,
  order: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_PROJECT_PAGES_TOTAL, minimum: 0 }),
  ),
  projectId: id,
  purpose: projectPagePurposeEffectSchema,
  /** +1 per commit to the Page; `project.page.restore` and `history` name it. */
  revision: projectPageRevisionEffectSchema,
  schemaVersion: Schema.Literal(PROJECT_PAGE_SCHEMA_VERSION),
  slug: projectPageSlugEffectSchema,
  state: Schema.Literals(["active", "archived"]),
  /** +1 when a change adds, moves or archives a block or sets the Page's title or purpose. */
  structureRevision: projectPageRevisionEffectSchema,
  title: projectPageTitleEffectSchema,
  updatedAt: recordedAtEffectSchema,
  updatedBy: projectPageActorEffectSchema,
};

/** A Page's fields without its blocks, as `project.page.list` returns them. */
export const projectPageSummaryEffectSchema = Schema.Struct(pageFields);

/** A Page and its blocks, in order. Block ids are unique within the Page. */
export const projectPageEffectSchema = Schema.Struct({
  ...pageFields,
  blocks: Schema.Array(projectPageBlockEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGE_BLOCKS),
  ),
}).check(
  Schema.makeFilter(
    (page) =>
      new Set(page.blocks.map(({ id }) => id)).size === page.blocks.length,
    { expected: "block ids unique within the Page" },
  ),
);

const placementFields = {
  after: Schema.optional(projectPageBlockIdEffectSchema),
  before: Schema.optional(projectPageBlockIdEffectSchema),
};
const onePlacement = (op: {
  readonly after?: string;
  readonly before?: string;
}): boolean => op.after === undefined || op.before === undefined;

const setFields = {
  blockId: projectPageBlockIdEffectSchema,
  editors: Schema.optional(editorsEffectSchema),
  expectedRevision: projectPageRevisionEffectSchema,
  keeper: Schema.optional(projectPageGrantEffectSchema),
  op: Schema.Literal("block.set"),
  purpose: Schema.optional(projectPagePurposeEffectSchema),
};
/** The fields of a `block.set` beside the block's content. */
export const projectPageBlockSetFieldsEffectSchema = Schema.Struct(setFields);
/** Replaces a block's content, and its purpose, keeper or editors when given; the type stays. */
export const projectPageBlockSetOpEffectSchema = perType(setFields);
export const projectPageBlockAddOpEffectSchema = Schema.Struct({
  ...placementFields,
  block: projectPageBlockDefinitionEffectSchema,
  op: Schema.Literal("block.add"),
}).check(
  Schema.makeFilter(onePlacement, { expected: "before or after, not both" }),
);
/** The changes that name a block or the Page without content: move, archive and `page.set`. */
export const projectPageLayoutOpEffectSchema = Schema.Union([
  Schema.Struct({
    ...placementFields,
    blockId: projectPageBlockIdEffectSchema,
    op: Schema.Literal("block.move"),
  }).check(
    Schema.makeFilter(
      (op) => onePlacement(op) && (op.after ?? op.before) !== undefined,
      { expected: "exactly one of before or after" },
    ),
  ),
  Schema.Struct({
    blockId: projectPageBlockIdEffectSchema,
    expectedRevision: projectPageRevisionEffectSchema,
    op: Schema.Literal("block.archive"),
  }),
  Schema.Struct({
    op: Schema.Literal("page.set"),
    purpose: Schema.optional(projectPagePurposeEffectSchema),
    title: Schema.optional(projectPageTitleEffectSchema),
  }).check(
    Schema.makeFilter(
      (op) => op.title !== undefined || op.purpose !== undefined,
      { expected: "a title or a purpose" },
    ),
  ),
]);

/**
 * One change in a `project.page.patch`. `block.set` and `block.archive`
 * compare the block's own revision, so writers of different blocks never
 * conflict. `block.add`, `block.move` and `page.set` compare the Page's
 * structure revision.
 */
export const projectPagePatchOpEffectSchema = Schema.Union([
  projectPageBlockSetOpEffectSchema,
  projectPageBlockAddOpEffectSchema,
  projectPageLayoutOpEffectSchema,
]);
