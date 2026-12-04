import type { DatabaseSync } from "node:sqlite";

import {
  PROJECT_PAGE_SCHEMA_VERSION,
  type ProjectPage,
  type ProjectPageActor,
  projectPageActorSchema,
  type ProjectPageBlock,
  projectPageBlockSchema,
  type ProjectPageHistoryEntry,
  projectPageSchema,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** What one revision leaves of a Page; its id, Project, slug and order live on the Page row. */
export type PageSnapshot = Pick<
  ProjectPage,
  "blocks" | "purpose" | "state" | "structureRevision" | "title"
>;

/** A Page row: identity, order and the revision it stands at. */
export type PageRow = {
  /** The last revision of every block id the Page ever used; an id is never reused. */
  readonly blockRevisions: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly pageId: string;
  readonly position: number;
  readonly projectId: string;
  readonly revision: string;
  readonly slug: string;
  readonly state: ProjectPage["state"];
};

export type RevisionRow = Omit<ProjectPageHistoryEntry, "revision"> & {
  readonly pageId: string;
  readonly revision: string;
  readonly snapshot: PageSnapshot;
};

const pageRowSchema = Schema.Struct({
  blockRevisions: Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.String),
  ),
  createdAt: Schema.String,
  pageId: Schema.String,
  position: Schema.Number,
  projectId: Schema.String,
  revision: Schema.Number,
  slug: Schema.String,
  state: Schema.Literals(["active", "archived"]),
});
const decodePageRow = Schema.decodeUnknownSync(pageRowSchema, {
  onExcessProperty: "error",
});

/** A JSON column; the protocol schema that reads it checks its shape. */
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const PAGE_COLUMNS = `page_id AS pageId, project_id AS projectId, slug, position,
  revision, state, block_revisions_json AS blockRevisions, created_at AS createdAt`;

const pageRowOf = (row: unknown): PageRow => {
  const decoded = decodePageRow(row);
  return { ...decoded, revision: String(decoded.revision) };
};

export const readPageRow = (
  database: DatabaseSync,
  pageId: string,
): PageRow | undefined => {
  const row = database
    .prepare(`SELECT ${PAGE_COLUMNS} FROM project_pages WHERE page_id = ?`)
    .get(pageId);
  return row === undefined ? undefined : pageRowOf(row);
};

export const readPageRowBySlug = (
  database: DatabaseSync,
  projectId: string,
  slug: string,
): PageRow | undefined => {
  const row = database
    .prepare(
      `SELECT ${PAGE_COLUMNS} FROM project_pages WHERE project_id = ? AND slug = ?`,
    )
    .get(projectId, slug);
  return row === undefined ? undefined : pageRowOf(row);
};

/** A Project's Pages: the active ones in order, then the archived ones. */
export const listPageRows = (
  database: DatabaseSync,
  projectId: string,
): readonly PageRow[] =>
  database
    .prepare(
      `SELECT ${PAGE_COLUMNS} FROM project_pages WHERE project_id = ?
       ORDER BY state = 'archived', position, page_id`,
    )
    .all(projectId)
    .map(pageRowOf);

export const insertPageRow = (
  database: DatabaseSync,
  row: Omit<PageRow, "revision" | "state">,
): void => {
  database
    .prepare(
      `INSERT INTO project_pages(page_id, project_id, slug, position, revision,
         state, block_revisions_json, created_at)
       VALUES (?, ?, ?, ?, 1, 'active', ?, ?)`,
    )
    .run(
      row.pageId,
      row.projectId,
      row.slug,
      row.position,
      JSON.stringify(row.blockRevisions),
      row.createdAt,
    );
};

/** Moves a Page to its next revision; the row another write moved matches nothing. */
export const advancePageRow = (
  database: DatabaseSync,
  row: PageRow,
  next: Pick<PageRow, "blockRevisions" | "revision" | "state">,
): boolean =>
  database
    .prepare(
      `UPDATE project_pages SET revision = ?, state = ?, block_revisions_json = ?
       WHERE page_id = ? AND revision = ?`,
    )
    .run(
      Number(next.revision),
      next.state,
      JSON.stringify(next.blockRevisions),
      row.pageId,
      Number(row.revision),
    ).changes === 1;

export const setPagePositions = (
  database: DatabaseSync,
  pageIds: readonly string[],
): void => {
  const statement = database.prepare(
    "UPDATE project_pages SET position = ? WHERE page_id = ?",
  );
  pageIds.forEach((pageId, position) => statement.run(position, pageId));
};

export const insertRevisionRow = (
  database: DatabaseSync,
  row: Omit<RevisionRow, "receiptId">,
): void => {
  database
    .prepare(
      `INSERT INTO project_page_revisions(page_id, revision, operation, command_id,
         actor_json, block_ids_json, diff_summary, snapshot_json, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.pageId,
      Number(row.revision),
      row.operation,
      Option.getOrNull(Option.fromUndefinedOr(row.commandId)),
      JSON.stringify(row.actor),
      JSON.stringify(row.blockIds),
      row.diffSummary,
      JSON.stringify(row.snapshot),
      row.at,
    );
};

const revisionRowSchema = Schema.Struct({
  actor: Schema.fromJsonString(Schema.Unknown),
  at: Schema.String,
  blockIds: Schema.fromJsonString(Schema.Array(Schema.String)),
  commandId: Schema.NullOr(Schema.String),
  diffSummary: Schema.String,
  operation: Schema.Literals([
    "project.create",
    "project.page.archive",
    "project.page.create",
    "project.page.patch",
    "project.page.restore",
  ]),
  pageId: Schema.String,
  receiptId: Schema.NullOr(Schema.String),
  revision: Schema.Number,
  snapshot: Schema.fromJsonString(Schema.Unknown),
});
const decodeRevisionRow = Schema.decodeUnknownSync(revisionRowSchema, {
  onExcessProperty: "error",
});

const snapshotSchema = Schema.Struct({
  blocks: Schema.Array(Schema.Unknown),
  purpose: Schema.String,
  state: Schema.Literals(["active", "archived"]),
  structureRevision: Schema.String,
  title: Schema.String,
});
const decodeSnapshot = Schema.decodeUnknownSync(snapshotSchema, {
  onExcessProperty: "error",
});

/** A stored snapshot; `pageOf` checks the bounds again on the whole Page. */
const snapshotOf = (value: unknown): PageSnapshot => {
  const snapshot = decodeSnapshot(value);
  return {
    ...snapshot,
    blocks: snapshot.blocks.map((block) => projectPageBlockSchema.parse(block)),
  };
};

const revisionRowOf = (row: unknown): RevisionRow => {
  const decoded = decodeRevisionRow(row);
  return {
    actor: projectPageActorSchema.parse(decoded.actor),
    at: decoded.at,
    blockIds: decoded.blockIds,
    ...(decoded.commandId === null ? {} : { commandId: decoded.commandId }),
    diffSummary: decoded.diffSummary,
    operation: decoded.operation,
    pageId: decoded.pageId,
    ...(decoded.receiptId === null ? {} : { receiptId: decoded.receiptId }),
    revision: String(decoded.revision),
    snapshot: snapshotOf(decoded.snapshot),
  };
};

const REVISION_COLUMNS = `r.page_id AS pageId, r.revision, r.operation,
  r.command_id AS commandId, c.receipt_id AS receiptId, r.actor_json AS actor,
  r.block_ids_json AS blockIds, r.diff_summary AS diffSummary,
  r.snapshot_json AS snapshot, r.recorded_at AS at`;
const REVISION_SOURCE = `project_page_revisions AS r
  LEFT JOIN command_receipts AS c ON c.command_id = r.command_id`;

export const readRevisionRow = (
  database: DatabaseSync,
  pageId: string,
  revision: string,
): RevisionRow | undefined => {
  const row = database
    .prepare(
      `SELECT ${REVISION_COLUMNS} FROM ${REVISION_SOURCE}
       WHERE r.page_id = ? AND r.revision = ?`,
    )
    .get(pageId, Number(revision));
  return row === undefined ? undefined : revisionRowOf(row);
};

/** Newest first, below `before` when given. */
export const listRevisionRows = (
  database: DatabaseSync,
  input: {
    readonly before?: string;
    readonly limit: number;
    readonly pageId: string;
  },
): readonly RevisionRow[] =>
  database
    .prepare(
      `SELECT ${REVISION_COLUMNS} FROM ${REVISION_SOURCE}
       WHERE r.page_id = ? AND r.revision < ?
       ORDER BY r.revision DESC LIMIT ?`,
    )
    .all(
      input.pageId,
      input.before === undefined
        ? Number.MAX_SAFE_INTEGER
        : Number(input.before),
      input.limit,
    )
    .map(revisionRowOf);

/** The Page as a revision left it, under its row's identity and current order. */
export const pageOf = (row: PageRow, revision: RevisionRow): ProjectPage =>
  projectPageSchema.parse({
    ...revision.snapshot,
    createdAt: row.createdAt,
    id: row.pageId,
    order: row.position,
    projectId: row.projectId,
    revision: revision.revision,
    schemaVersion: PROJECT_PAGE_SCHEMA_VERSION,
    slug: row.slug,
    updatedAt: revision.at,
    updatedBy: revision.actor,
  });

/** Who last wrote a block, from the newest revision that names it. */
export const lastWriterOf = (
  database: DatabaseSync,
  pageId: string,
  blockId: string,
): ProjectPageActor | undefined => {
  const row = database
    .prepare(
      `SELECT actor_json AS actor FROM project_page_revisions AS r
       WHERE r.page_id = ? AND EXISTS (
         SELECT 1 FROM json_each(r.block_ids_json) WHERE value = ?)
       ORDER BY r.revision DESC LIMIT 1`,
    )
    .get(pageId, blockId);
  return row === undefined
    ? undefined
    : projectPageActorSchema.parse(decodeJson(row.actor));
};

/** A block as it stood at one of its revisions, searched in the newest `depth` Page revisions. */
export const blockAtRevision = (
  database: DatabaseSync,
  input: {
    readonly blockId: string;
    readonly depth: number;
    readonly pageId: string;
    readonly revision: string;
  },
): ProjectPageBlock | undefined => {
  const row = database
    .prepare(
      `SELECT b.value AS block FROM (
         SELECT snapshot_json FROM project_page_revisions
         WHERE page_id = ? ORDER BY revision DESC LIMIT ?
       ) AS r, json_each(r.snapshot_json, '$.blocks') AS b
       WHERE json_extract(b.value, '$.id') = ?
         AND json_extract(b.value, '$.revision') = ?
       LIMIT 1`,
    )
    .get(input.pageId, input.depth, input.blockId, input.revision);
  if (row === undefined) return undefined;
  return projectPageBlockSchema.parse(decodeJson(row.block));
};

/** The revision a Page row and its newest revision row stand at, together. */
export const currentPage = (
  database: DatabaseSync,
  pageId: string,
): undefined | { readonly row: PageRow; readonly snapshot: PageSnapshot } => {
  const row = readPageRow(database, pageId);
  if (row === undefined) return undefined;
  const revision = readRevisionRow(database, pageId, row.revision);
  if (revision === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `The Page ${pageId} has no revision ${row.revision}.`,
    );
  return { row, snapshot: revision.snapshot };
};
