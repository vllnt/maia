import {
  PROJECT_PAGE_SCHEMA_VERSION,
  type ProjectPage,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import type {
  ProjectPageRequestOf,
  ProjectPageResult,
  ProjectPageStoreContext,
} from "./stored/index.js";
import {
  listPageRows,
  listRevisionRows,
  pageOf,
  readPageRow,
  readPageRowBySlug,
  readRevisionRow,
} from "./stored/index.js";
import { orderRevision, requireReach } from "./stored/index.js";

const DEFAULT_HISTORY_PAGE = 20;

const missing = (page: string) =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The Project has no Page ${page}.`,
  );

/** Each Page as its current revision leaves it, active ones first in order. */
export const listPages = (
  context: ProjectPageStoreContext,
  parameters: ProjectPageRequestOf<"project.page.list">,
): ProjectPageResult => {
  requireReach(context, parameters.projectId);
  const pages = listPageRows(context.database, parameters.projectId)
    .filter(
      ({ state }) => parameters.includeArchived === true || state === "active",
    )
    .map((row) => {
      const revision = readRevisionRow(
        context.database,
        row.pageId,
        row.revision,
      );
      if (revision === undefined) throw missing(row.pageId);
      const { blocks: _blocks, ...summary } = pageOf(row, revision);
      return summary;
    });
  return {
    method: "project.page.list",
    orderRevision: orderRevision(context.database, parameters.projectId),
    pages,
    projectId: parameters.projectId,
  };
};

/** What the Page is for and what it holds, in plain sentences an agent reads first. */
const summaryOf = (page: ProjectPage): string => {
  const blocks = page.blocks
    .map(({ id, purpose, type }) => `${id} (${type}): ${purpose}`)
    .join("; ");
  const text = `${page.title} (${page.slug}, ${page.state}, revision ${page.revision}): ${page.purpose} It holds ${String(page.blocks.length)} blocks${blocks === "" ? "." : `: ${blocks}`}`;
  return text.length > 1024 ? `${text.slice(0, 1023)}…` : text;
};

/** The Page a show names by id or by slug, when it belongs to the Project. */
const shownRow = (
  context: ProjectPageStoreContext,
  parameters: ProjectPageRequestOf<"project.page.show">,
) => {
  const { pageId, projectId, slug } = parameters;
  const row =
    pageId === undefined
      ? readPageRowBySlug(context.database, projectId, slug ?? "")
      : readPageRow(context.database, pageId);
  if (row?.projectId !== projectId) throw missing(pageId ?? slug ?? "");
  return row;
};

export const showPage = (
  context: ProjectPageStoreContext,
  parameters: ProjectPageRequestOf<"project.page.show">,
): ProjectPageResult => {
  requireReach(context, parameters.projectId);
  const row = shownRow(context, parameters);
  const wanted = parameters.revision ?? row.revision;
  const revision = readRevisionRow(context.database, row.pageId, wanted);
  if (revision === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Page has no revision ${wanted}.`,
    );
  const page = pageOf(row, revision);
  return {
    method: "project.page.show",
    page,
    schema: PROJECT_PAGE_SCHEMA_VERSION,
    summary: summaryOf(page),
  };
};

/** Newest first: who made each revision, with which command, and what it changed. */
export const pageHistory = (
  context: ProjectPageStoreContext,
  parameters: ProjectPageRequestOf<"project.page.history">,
): ProjectPageResult => {
  requireReach(context, parameters.projectId);
  const row = readPageRow(context.database, parameters.pageId);
  if (row?.projectId !== parameters.projectId) throw missing(parameters.pageId);
  const limit = parameters.limit ?? DEFAULT_HISTORY_PAGE;
  const rows = listRevisionRows(context.database, {
    limit,
    pageId: row.pageId,
    ...(parameters.beforeRevision === undefined
      ? {}
      : { before: parameters.beforeRevision }),
  });
  const oldest = rows.at(-1)?.revision;
  return {
    entries: rows.map(
      ({ pageId: _pageId, snapshot: _snapshot, ...entry }) => entry,
    ),
    method: "project.page.history",
    ...(rows.length === limit && oldest !== undefined && oldest !== "1"
      ? { nextBeforeRevision: oldest }
      : {}),
    pageId: row.pageId,
  };
};
