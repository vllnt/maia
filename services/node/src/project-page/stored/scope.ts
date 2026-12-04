import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { ProjectPageStoreContext } from "./contract.js";
import type { PageRow, PageSnapshot } from "./records.js";
import { currentPage } from "./records.js";

/**
 * The Project a request names exists, and a Session caller belongs to it: a
 * Session never reads or writes another Project's Pages.
 */
export const requireReach = (
  context: ProjectPageStoreContext,
  projectId: string,
): void => {
  const own = context.caller.projectId;
  if (own !== undefined && own !== projectId)
    throw makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A Session reaches the Pages of its own Project only.",
    );
  const found = context.database
    .prepare("SELECT 1 AS found FROM projects WHERE project_id = ?")
    .get(projectId);
  if (found === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project was not found.",
    );
};

/** A Page of the named Project, at its current revision. */
export const requirePage = (
  context: ProjectPageStoreContext,
  input: { readonly pageId: string; readonly projectId: string },
): { readonly row: PageRow; readonly snapshot: PageSnapshot } => {
  const page = currentPage(context.database, input.pageId);
  if (page?.row.projectId !== input.projectId)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Project has no Page ${input.pageId}.`,
    );
  return page;
};
