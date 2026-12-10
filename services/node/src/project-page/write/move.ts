import {
  PROJECT_PAGE_AGGREGATE_TYPE,
  PROJECT_PAGE_HOME_SLUG,
  PROJECT_PAGE_ORDER_AGGREGATE_TYPE as ORDER_AGGREGATE_TYPE,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import type {
  PageRow,
  ProjectPageRequest,
  ProjectPageResult,
  ProjectPageStoreContext,
} from "../stored/index.js";
import {
  listPageRows,
  pageSummaries,
  requireReach,
  updatePagePosition,
} from "../stored/index.js";

import { authorizeReservedPage, requireOrchestrator } from "./authority.js";
import {
  type CommandIdentity,
  commandIdentity,
  priorCommand,
  receiptFields,
} from "./commit.js";

type Move = Extract<
  ProjectPageRequest,
  { readonly method: "project.page.move" }
>;

const activePage = (
  rows: readonly PageRow[],
  pageId: string,
  archivedHint: string,
): PageRow => {
  const row = rows.find((candidate) => candidate.pageId === pageId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `The Project has no Page ${pageId}.`,
    );
  if (row.state === "archived")
    throw makeNodeRuntimeError(
      "page_archived",
      `The Page ${pageId} is archived; ${archivedHint}.`,
    );
  return row;
};

/** Refuses a move of the Home and a move before it: the Home stays first. */
const homeStaysFirst = (
  moving: PageRow,
  anchor: PageRow,
  before: boolean,
): void => {
  if (
    moving.slug === PROJECT_PAGE_HOME_SLUG ||
    (anchor.slug === PROJECT_PAGE_HOME_SLUG && before)
  )
    throw makeNodeRuntimeError(
      "page_home_required",
      "The Home Page stays first; place the Page after it or after another Page.",
    );
};

/** Every Page of the Project in its new order: the active ones, then the archived ones. */
const reordered = (
  rows: readonly PageRow[],
  parameters: Move["parameters"],
): readonly PageRow[] => {
  const anchorId = parameters.after ?? parameters.before ?? "";
  const moving = activePage(
    rows,
    parameters.pageId,
    "restore it before moving it",
  );
  const anchorRow = activePage(
    rows,
    anchorId,
    "place the Page next to an active one",
  );
  homeStaysFirst(moving, anchorRow, parameters.after === undefined);
  const others = rows.filter(
    ({ pageId, state }) => state === "active" && pageId !== moving.pageId,
  );
  const anchor = others.findIndex(({ pageId }) => pageId === anchorId);
  const at = parameters.after === undefined ? anchor : anchor + 1;
  return [
    ...others.slice(0, at),
    moving,
    ...others.slice(at),
    ...rows.filter(({ state }) => state === "archived"),
  ];
};

const authorizedOrder = (
  context: ProjectPageStoreContext,
  parameters: Move["parameters"],
): readonly PageRow[] => {
  const rows = listPageRows(context.database, parameters.projectId);
  const ids = new Set([parameters.pageId, parameters.after, parameters.before]);
  rows.forEach((r) => {
    if (ids.has(r.pageId)) authorizeReservedPage(context, r.slug, "moves");
  });
  const order = reordered(rows, parameters);
  order.forEach((r, pos) => {
    if (r.position !== pos) authorizeReservedPage(context, r.slug, "moves");
  });
  return order;
};

/** The order's next revision, guarded against a concurrent move. */
const orderRevision = (
  context: ProjectPageStoreContext,
  projectId: string,
): bigint =>
  BigInt(
    getAggregateRevision(context.database, {
      aggregateId: projectId,
      aggregateType: ORDER_AGGREGATE_TYPE,
    }) ?? "0",
  );

/** Numbers the Pages from 0 in their new order. */
const writeOrder = (
  context: ProjectPageStoreContext,
  order: readonly PageRow[],
): void => {
  order.forEach((row, position) => {
    updatePagePosition(context.database, row.pageId, position);
  });
};

const commitMove = (
  context: ProjectPageStoreContext,
  parameters: Move["parameters"],
  identity: CommandIdentity,
): PersistedCommandResult => {
  requireOrchestrator(context, "orders a Project's Pages");
  const { pageId, projectId } = parameters;
  const order = authorizedOrder(context, parameters);
  const ids = JSON.stringify({ pageId, projectId });
  return commitCommandWithMutation({
    database: context.database,
    input: {
      ...identity,
      aggregateId: projectId,
      aggregateType: ORDER_AGGREGATE_TYPE,
      eventPayloadJson: ids,
      eventType: "project.page.moved",
      expectedRevision: orderRevision(context, projectId),
      resultJson: ids,
      targetId: pageId,
      targetType: PROJECT_PAGE_AGGREGATE_TYPE,
    },
    mutate: () => {
      writeOrder(context, order);
    },
    recordedAt: context.now,
  });
};

/**
 * Puts a Page before or after another active Page and numbers the Project's
 * Pages again from 0. A replay returns the first receipt and today's order.
 */
export const movePage = (
  context: ProjectPageStoreContext,
  request: Move,
): ProjectPageResult => {
  const { method, parameters } = request;
  requireReach(context, parameters.projectId);
  const identity = commandIdentity(context, request);
  const persisted =
    priorCommand(context, identity) ??
    commitMove(context, parameters, identity);
  return {
    ...receiptFields(parameters.commandId, persisted),
    method,
    pageId: parameters.pageId,
    pages: pageSummaries(context, { projectId: parameters.projectId }),
    projectId: parameters.projectId,
  };
};
