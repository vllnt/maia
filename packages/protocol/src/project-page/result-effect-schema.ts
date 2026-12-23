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
  MAX_PROJECT_PAGES,
  MAX_PROJECT_PAGES_TOTAL,
  PROJECT_PAGE_AGGREGATE_TYPE,
  PROJECT_PAGE_SCHEMA_VERSION,
  projectPageActorEffectSchema,
  projectPageBlockEffectSchema,
  projectPageBlockIdEffectSchema,
  projectPageEffectSchema,
  projectPageRevisionEffectSchema,
  projectPageSummaryEffectSchema,
} from "./model/effect-schema.js";
import {
  MAX_PROJECT_PAGE_HISTORY_PAGE,
  MAX_PROJECT_PAGE_PATCH_OPS,
} from "./request-effect-schema.js";

const MAX_SUMMARY_LENGTH = 1024;
const MAX_DIFF_PATHS = 32;

/** The changed-page refusal a `project.page.patch` answers with, instead of an error, so it can carry the current blocks. */
export const PROJECT_PAGE_REVISION_CONFLICT = "page_revision_conflict";

const blockIdsEffectSchema = Schema.Array(projectPageBlockIdEffectSchema).check(
  Schema.isMaxLength(MAX_PROJECT_PAGE_BLOCKS),
);
export const projectPageListResultEffectSchema = Schema.Struct({
  method: Schema.Literal("project.page.list"),
  pages: Schema.Array(projectPageSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_PAGES_TOTAL),
  ),
  projectId: id,
});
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
