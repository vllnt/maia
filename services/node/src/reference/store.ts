import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type { ReferenceKind, ReferenceResolveResult } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead } from "../storage/journal/index.js";

import {
  ambiguousFrom,
  ancestorKeys,
  decodePathRow,
  decodeRows,
  distinct,
  idPrefix,
  KINDS,
  noDefault,
  notFound,
  type Query,
  type Reference,
  type ReferenceStore,
  resolvedFrom,
  type Row,
  ROW_LIMIT,
  settle,
} from "./store/index.js";
export { type ReferenceQuery, type ReferenceStore } from "./store/index.js";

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
       SELECT keys.depth AS depth, 1 AS checkout, workspaces.name AS name,
         workspaces.project_id AS projectId, projects.name AS projectName,
         workspaces.workspace_id AS workspaceId
       FROM keys
       JOIN workspace_checkouts ON workspace_checkouts.path_key = keys.key
         AND workspace_checkouts.state = 'ready'
       JOIN workspaces
         ON workspaces.workspace_id = workspace_checkouts.workspace_id
         AND workspaces.state = 'ready'
       JOIN projects ON projects.project_id = workspaces.project_id
       UNION ALL
       SELECT keys.depth, 0, projects.name, projects.project_id,
         projects.name, NULL
       FROM keys
       JOIN repositories ON repositories.root_path_key = keys.key
       JOIN projects ON projects.project_id = repositories.project_id
       ORDER BY depth, checkout DESC LIMIT 1`,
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
