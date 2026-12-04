import { PROJECT_PAGE_ORDER_AGGREGATE_TYPE } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import type {
  ProjectPageRequestOf,
  ProjectPageResult,
  ProjectPageStoreContext,
} from "../stored/index.js";
import { listPageRows, setPagePositions } from "../stored/index.js";
import { orderRevision, requireReach } from "../stored/index.js";

import {
  type CommandIdentity,
  commandIdentity,
  priorCommand,
  receiptFields,
} from "./commit.js";

type Reorder = ProjectPageRequestOf<"project.page.reorder">;

const changedMeanwhile = (detail: string) =>
  makeNodeRuntimeError(
    "storage_conflict",
    `${detail}; list the Pages and try again.`,
    true,
  );

/** The order a reorder expects, naming every active Page of the Project once. */
const requireCurrentOrder = (
  context: ProjectPageStoreContext,
  parameters: Reorder,
): string => {
  const current = orderRevision(context.database, parameters.projectId);
  if (current !== parameters.expectedOrderRevision)
    throw changedMeanwhile(
      `The Pages' order stands at revision ${current}, not ${parameters.expectedOrderRevision}`,
    );
  const active = listPageRows(context.database, parameters.projectId)
    .filter(({ state }) => state === "active")
    .map(({ pageId }) => pageId);
  const named = new Set(parameters.pageIds);
  if (active.length !== named.size || !active.every((id) => named.has(id)))
    throw changedMeanwhile(
      "A reorder names every active Page of the Project once",
    );
  return current;
};

const commitOrder = (
  context: ProjectPageStoreContext,
  parameters: Reorder,
  identity: CommandIdentity,
): PersistedCommandResult => {
  const current = requireCurrentOrder(context, parameters);
  const revision = (BigInt(current) + 1n).toString();
  const { pageIds, projectId } = parameters;
  return commitCommandWithMutation({
    database: context.database,
    input: {
      ...identity,
      aggregateId: projectId,
      aggregateType: PROJECT_PAGE_ORDER_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ orderRevision: revision, projectId }),
      eventType: "project.page.reordered",
      expectedRevision: BigInt(current),
      resultJson: JSON.stringify({ orderRevision: revision }),
      targetId: projectId,
      targetType: PROJECT_PAGE_ORDER_AGGREGATE_TYPE,
    },
    mutate: () => {
      setPagePositions(context.database, pageIds);
    },
    recordedAt: context.now,
  });
};

/** Sets the order of a Project's active Pages, compared on the Project's order revision. */
export const reorderPages = (
  context: ProjectPageStoreContext,
  request: Extract<
    Parameters<typeof commandIdentity>[1],
    { readonly method: "project.page.reorder" }
  >,
): ProjectPageResult => {
  const { parameters } = request;
  const identity = commandIdentity(context, request);
  const persisted =
    priorCommand(context, identity) ??
    (() => {
      requireReach(context, parameters.projectId);
      return commitOrder(context, parameters, identity);
    })();
  return {
    ...receiptFields(parameters.commandId, persisted),
    method: "project.page.reorder",
    orderRevision: persisted.aggregateRevision,
    pageIds: parameters.pageIds,
    projectId: parameters.projectId,
  };
};
