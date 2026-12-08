import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  MAX_REFERENCE_CANDIDATES,
  MIN_REFERENCE_PREFIX_LENGTH,
  type ReferenceKind,
  type ReferenceResolveResult,
  referenceResolveResultSchema,
} from "@maiaos/protocol";
import { type Effect, Schema } from "effect";

import { repositoryPathKey } from "../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreRead } from "../storage/journal/index.js";

/** Where each kind lives: its table, ID and label columns and its Project. */
const KINDS: Readonly<
  Record<
    ReferenceKind,
    {
      readonly id: string;
      readonly label: string;
      readonly noun: string;
      readonly project?: string;
      readonly table: string;
    }
  >
> = {
  connection: {
    id: "connection_id",
    label: "name",
    noun: "Connection",
    table: "connections",
  },
  container: {
    id: "container_id",
    label: "name",
    noun: "Container",
    table: "containers",
  },
  project: {
    id: "project_id",
    label: "name",
    noun: "Project",
    table: "projects",
  },
  session: {
    id: "session_id",
    label: "title",
    noun: "Session",
    project:
      "(SELECT project_id FROM workspaces WHERE workspaces.workspace_id = sessions.workspace_id)",
    table: "sessions",
  },
  workspace: {
    id: "workspace_id",
    label: "name",
    noun: "Workspace",
    project: "workspaces.project_id",
    table: "workspaces",
  },
};

const rowSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
});
type Row = typeof rowSchema.Type;
const decodeRows = Schema.decodeUnknownSync(Schema.Array(rowSchema));

/** Enough rows to tell one match from more than the candidates shown. */
const ROW_LIMIT = MAX_REFERENCE_CANDIDATES + 1;
const HEX = /^[0-9a-f]+$/u;

type Query = { readonly kind: ReferenceKind; readonly projectId?: string };
type Filter = {
  readonly values: readonly SQLInputValue[];
  readonly where: string;
};

const selectRows = (
  database: DatabaseSync,
  query: Query,
  { values, where }: Filter,
): readonly Row[] => {
  const kind = KINDS[query.kind];
  const scope =
    query.projectId === undefined || kind.project === undefined
      ? { sql: "", values: [] }
      : { sql: ` AND ${kind.project} = ?`, values: [query.projectId] };
  return decodeRows(
    database
      .prepare(
        `SELECT ${kind.id} AS id, ${kind.label} AS label,
           ${kind.project ?? "NULL"} AS projectId
         FROM ${kind.table} WHERE (${where})${scope.sql}
         ORDER BY ${kind.id} LIMIT ${String(ROW_LIMIT)}`,
      )
      .all(...values, ...scope.values),
  );
};

/** `3fa9…` or `session_3fa9…` names the IDs that start with it. */
const idPrefix = (
  kind: ReferenceKind,
  reference: string,
): string | undefined => {
  const tag = `${kind}_`;
  const digits = reference.startsWith(tag)
    ? reference.slice(tag.length)
    : reference;
  return digits.length >= MIN_REFERENCE_PREFIX_LENGTH && HEX.test(digits)
    ? `${tag}${digits}`
    : undefined;
};

const distinct = (rows: readonly Row[]): readonly Row[] =>
  rows.filter(
    (row, index) => rows.findIndex((other) => other.id === row.id) === index,
  );

/** A matched resource; a database column may hold no label or Project. */
type Found = {
  readonly id: string;
  readonly label?: null | string;
  readonly projectId?: null | string;
};

const resolvedFrom = (
  kind: ReferenceKind,
  row: Found,
  match: "id" | "name" | "path" | "prefix" | "selection",
): ReferenceResolveResult =>
  referenceResolveResultSchema.parse({
    id: row.id,
    kind,
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    match,
    method: "reference.resolve",
    outcome: "resolved",
    ...(typeof row.projectId === "string" ? { projectId: row.projectId } : {}),
  });

const ambiguousFrom = (
  kind: ReferenceKind,
  rows: readonly Row[],
): ReferenceResolveResult =>
  referenceResolveResultSchema.parse({
    candidates: rows.slice(0, MAX_REFERENCE_CANDIDATES).map((row) => ({
      id: row.id,
      ...(row.label === null ? {} : { label: row.label }),
    })),
    kind,
    method: "reference.resolve",
    outcome: "ambiguous",
  });

const notFound = (kind: ReferenceKind, reference: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No ${KINDS[kind].noun} matches '${reference}'.`,
  );

/** One answer for the rows a step matched, or none to try the next step. */
const settle = (
  kind: ReferenceKind,
  rows: readonly Row[],
  match: "name" | "prefix",
): ReferenceResolveResult | undefined => {
  const [first] = rows;
  if (first === undefined) return undefined;
  return rows.length === 1
    ? resolvedFrom(kind, first, match)
    : ambiguousFrom(kind, rows);
};

type Reference = Query & { readonly reference: string };

const prefixRowsOf = (
  database: DatabaseSync,
  query: Reference,
): readonly Row[] => {
  const prefix = idPrefix(query.kind, query.reference);
  return prefix === undefined
    ? []
    : selectRows(database, query, {
        values: [prefix.length, prefix],
        where: `substr(${KINDS[query.kind].id}, 1, ?) = ?`,
      });
};

/** The ID prefix and exact name matches together, or else the names that differ in letter case. */
const matchingRows = (
  database: DatabaseSync,
  query: Reference,
): ReferenceResolveResult | undefined => {
  const { kind, reference } = query;
  const columns = KINDS[kind];
  const prefixRows = prefixRowsOf(database, query);
  const nameRows = selectRows(database, query, {
    values: [reference],
    where: `${columns.label} = ?`,
  });
  return (
    settle(
      kind,
      distinct([...prefixRows, ...nameRows]),
      nameRows.length > 0 ? "name" : "prefix",
    ) ??
    settle(
      kind,
      selectRows(database, query, {
        values: [reference],
        where: `${columns.label} = ? COLLATE NOCASE`,
      }),
      "name",
    )
  );
};

/**
 * The exact ID wins. Otherwise one match resolves, more are ambiguous and
 * none is not found.
 */
const resolveReference = (
  database: DatabaseSync,
  query: Reference,
): ReferenceResolveResult => {
  const [exact] = selectRows(database, query, {
    values: [query.reference],
    where: `${KINDS[query.kind].id} = ?`,
  });
  if (exact !== undefined) return resolvedFrom(query.kind, exact, "id");
  const answer = matchingRows(database, query);
  if (answer === undefined) throw notFound(query.kind, query.reference);
  return answer;
};

/** Every ancestor of a resolved absolute path, longest first. */
const ancestorKeys = (path: string): readonly string[] => {
  const parts = path.split("/").filter((part) => part !== "");
  return [
    ...parts.map(
      (_, index) => `/${parts.slice(0, parts.length - index).join("/")}`,
    ),
    "/",
  ].map(repositoryPathKey);
};

const pathRowSchema = Schema.Struct({
  checkoutFolder: Schema.Number,
  depth: Schema.Number,
  name: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  workspaceId: Schema.NullOr(Schema.String),
});
const decodePathRow = Schema.decodeUnknownSync(pathRowSchema);

/**
 * The deepest registered folder containing the path: a ready Workspace
 * checkout, or a Project's repository root. A checkout wins over its
 * repository root at the same depth.
 */
const containingFolder = (database: DatabaseSync, path: string) => {
  const row = database
    .prepare(
      `WITH keys(key, depth) AS (
         SELECT value, CAST(key AS INTEGER) FROM json_each(?1)
       )
       SELECT keys.depth AS depth, 1 AS checkoutFolder, workspaces.name AS name,
         workspaces.project_id AS projectId, projects.name AS projectName,
         workspaces.workspace_id AS workspaceId
       FROM keys
       JOIN checkout_folders ON checkout_folders.path_key = keys.key
         AND checkout_folders.state = 'ready'
       JOIN workspaces
         ON workspaces.workspace_id = checkout_folders.workspace_id
         AND workspaces.state = 'ready'
       JOIN projects ON projects.project_id = workspaces.project_id
       UNION ALL
       SELECT keys.depth, 0, projects.name, projects.project_id,
         projects.name, NULL
       FROM keys
       JOIN repositories ON repositories.root_path_key = keys.key
       JOIN projects ON projects.project_id = repositories.project_id
       ORDER BY depth, checkoutFolder DESC LIMIT 1`,
    )
    .get(JSON.stringify(ancestorKeys(path)));
  return row === undefined ? undefined : decodePathRow(row);
};

const selectedWorkspace = (database: DatabaseSync): Row | undefined => {
  const [row] = decodeRows(
    database
      .prepare(
        `SELECT workspaces.workspace_id AS id, workspaces.name AS label,
           workspaces.project_id AS projectId
         FROM active_workspace_context
         JOIN workspaces
           ON workspaces.workspace_id = active_workspace_context.workspace_id`,
      )
      .all(),
  );
  return row;
};

const noDefault = (kind: ReferenceKind): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No registered ${KINDS[kind].noun} contains this folder and no Workspace is selected.`,
  );

/** The Workspace of a Project found by its repository root: the one it has, else the selected one, else the choice. */
const workspaceOfProject = (
  database: DatabaseSync,
  projectId: string,
  selected: Row | undefined,
): ReferenceResolveResult => {
  const rows = selectRows(
    database,
    { kind: "workspace", projectId },
    { values: [], where: "1" },
  );
  const [only] = rows;
  if (only === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project of this folder has no Workspace.",
    );
  if (rows.length === 1) return resolvedFrom("workspace", only, "path");
  return selected?.projectId === projectId
    ? resolvedFrom("workspace", selected, "selection")
    : ambiguousFrom("workspace", rows);
};

type Folder = NonNullable<ReturnType<typeof containingFolder>>;

/** The Project or Workspace of the registered folder containing the caller's. */
const fromFolder = (
  database: DatabaseSync,
  kind: ReferenceKind,
  folder: Folder,
): ReferenceResolveResult => {
  if (kind === "project")
    return resolvedFrom(
      kind,
      { id: folder.projectId, label: folder.projectName },
      "path",
    );
  return folder.workspaceId === null
    ? workspaceOfProject(
        database,
        folder.projectId,
        selectedWorkspace(database),
      )
    : resolvedFrom(
        kind,
        {
          id: folder.workspaceId,
          label: folder.name,
          projectId: folder.projectId,
        },
        "path",
      );
};

/** The selected Workspace, or its Project. */
const fromSelection = (
  database: DatabaseSync,
  kind: ReferenceKind,
): ReferenceResolveResult => {
  const selected = selectedWorkspace(database);
  if (selected === undefined) throw noDefault(kind);
  if (kind === "workspace") return resolvedFrom(kind, selected, "selection");
  const [project] = selectRows(
    database,
    { kind: "project" },
    { values: [selected.projectId], where: "project_id = ?" },
  );
  if (project === undefined) throw noDefault(kind);
  return resolvedFrom(kind, project, "selection");
};

/**
 * The default Project or Workspace: the registered folder containing
 * `path`, else the selected Workspace.
 */
const resolveDefault = (
  database: DatabaseSync,
  kind: ReferenceKind,
  path: string | undefined,
): ReferenceResolveResult => {
  const folder =
    path === undefined ? undefined : containingFolder(database, path);
  return folder === undefined
    ? fromSelection(database, kind)
    : fromFolder(database, kind, folder);
};

export type ReferenceQuery = Query & {
  /** The caller's folder, already resolved through symbolic links. */
  readonly path?: string;
  readonly reference?: string;
};

export type ReferenceStore = {
  readonly resolve: (
    query: ReferenceQuery,
  ) => Effect.Effect<ReferenceResolveResult, NodeRuntimeError>;
};

/** Reads that turn what a person typed, or their folder, into exact IDs. */
export const makeReferenceStore = (input: {
  readonly database: DatabaseSync;
}): ReferenceStore => ({
  resolve: (query) =>
    wrapStoreRead(() =>
      query.reference === undefined
        ? resolveDefault(input.database, query.kind, query.path)
        : resolveReference(input.database, {
            kind: query.kind,
            reference: query.reference,
            ...(query.projectId === undefined
              ? {}
              : { projectId: query.projectId }),
          }),
    ),
});
