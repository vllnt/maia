import type { ProjectPage, ProjectPageSummary } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { ProjectPageStoreContext } from "./contract.js";
import {
  listPageRows,
  pageOf,
  type PageRow,
  readRevisionRow,
} from "./records.js";

/** The Page as its current revision leaves it. */
export const currentPageOf = (
  context: ProjectPageStoreContext,
  row: PageRow,
): ProjectPage => {
  const revision = readRevisionRow(context.database, row.pageId, row.revision);
  if (revision === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Project has no Page ${row.pageId}.`,
    );
  return pageOf(row, revision);
};

/** The Project's Pages without their blocks, active ones first in order. */
export const pageSummaries = (
  context: ProjectPageStoreContext,
  input: { readonly includeArchived?: boolean; readonly projectId: string },
): readonly ProjectPageSummary[] =>
  listPageRows(context.database, input.projectId)
    .filter(({ state }) => input.includeArchived === true || state === "active")
    .map((row) => {
      const { blocks: _blocks, ...summary } = currentPageOf(context, row);
      return summary;
    });
