import { Buffer } from "node:buffer";

import {
  type Interaction,
  type InteractionListParameters,
  type InteractionListResult,
  interactionListResultSchema,
  interactionShowResultSchema,
  MAX_INTERACTION_RESULT_BYTES,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { statementWithBigInts } from "../../session/storage/record/index.js";

import { type InteractionStoreContext, nullValue } from "./contract.js";
import {
  interactionCollectionSnapshot,
  interactionCursorCodec,
  staleInteractionCursor,
} from "./cursor.js";
import {
  decodeStoredInteraction,
  interactionSelect,
  readInteractionDetail,
  readStoredInteraction,
  requireInteractionScope,
} from "./records.js";

export const showInteraction = (
  context: InteractionStoreContext,
  interactionId: string,
) =>
  interactionShowResultSchema.parse({
    interaction: readInteractionDetail(
      context,
      readStoredInteraction(context, interactionId).interaction,
    ),
    method: "interaction.show",
  });
const page = (
  input: InteractionListParameters,
  items: readonly Interaction[],
  nextCursor?: string,
): InteractionListResult => ({
  items,
  method: "interaction.list",
  ...(nextCursor === undefined ? {} : { nextCursor }),
  projectId: input.projectId,
  sessionId: input.sessionId,
});
const pageRows = (
  context: InteractionStoreContext,
  input: InteractionListParameters,
  after: bigint,
) =>
  statementWithBigInts(
    context.database,
    `${interactionSelect} WHERE i.project_id = ? AND i.session_id = ? AND i.actor_id = ? AND i.sequence > ?
    AND (? IS NULL OR COALESCE(r.lifecycle_status, CASE WHEN i.expires_at IS NOT NULL AND i.expires_at <= ? THEN 'expired' ELSE 'pending' END) = ?)
    ORDER BY i.sequence LIMIT ?`,
  ).all(
    input.projectId,
    input.sessionId,
    context.actorId,
    after,
    input.lifecycleStatus ?? nullValue,
    context.now,
    input.lifecycleStatus ?? nullValue,
    input.limit + 1,
  );
type PageContext = {
  readonly context: InteractionStoreContext;
  readonly input: InteractionListParameters;
  readonly sign: (sequence: bigint) => string;
};
type PageAccumulator = {
  readonly done: boolean;
  readonly result: InteractionListResult;
};
const appendPageRow = (
  { context, input, sign }: PageContext,
  accumulated: PageAccumulator,
  row: { readonly hasMore: boolean; readonly value: unknown },
): PageAccumulator => {
  if (accumulated.done || accumulated.result.items.length >= input.limit)
    return accumulated;
  const value = decodeStoredInteraction(context, row.value);
  const result = page(
    input,
    [...accumulated.result.items, value.interaction],
    row.hasMore ? sign(value.sequence) : undefined,
  );
  return Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_INTERACTION_RESULT_BYTES
    ? { ...accumulated, done: true }
    : { done: false, result };
};
const boundedPage = (context: PageContext, rows: readonly unknown[]) => {
  const { result } = rows.reduce<PageAccumulator>(
    (accumulated, value, index) =>
      appendPageRow(context, accumulated, {
        hasMore: index + 1 < rows.length,
        value,
      }),
    { done: false, result: page(context.input, []) },
  );
  if (result.items.length === 0 && rows.length > 0)
    throw makeNodeRuntimeError(
      "frame_too_large",
      "An interaction exceeds the page byte budget.",
    );
  return interactionListResultSchema.parse(result);
};
export const listInteractions = (
  context: InteractionStoreContext,
  input: InteractionListParameters,
) => {
  requireInteractionScope(context, input);
  const snapshot = interactionCollectionSnapshot(context, input);
  if (snapshot.count === 0n) {
    if (input.afterCursor !== undefined) throw staleInteractionCursor();
    return interactionListResultSchema.parse(page(input, []));
  }
  const cursor = interactionCursorCodec(context, input, snapshot);
  return boundedPage(
    { context, input, sign: cursor.sign },
    pageRows(context, input, cursor.after),
  );
};
