import type {
  WebhooksDeliveriesResult,
  WebhooksListResult,
} from "@maiaos/protocol";

import { decodeJsonObject } from "../../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import { commitChange, confirmIdentity } from "./confirm.js";
import {
  parseWebhooksRequest,
  parseWebhooksResult,
  type WebhooksRequest,
  type WebhooksResult,
} from "./contract.js";
import {
  type ChangeConfirmRequest,
  previewChange,
  webhooksConflict,
  type WebhooksStoreContext,
} from "./preview.js";
import {
  deliveryFromRow,
  deliverySequence,
  listDeliveryRows,
  listWebhookRows,
  webhookFromRow,
  webhookSequence,
} from "./record.js";

const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): WebhooksResult =>
  parseWebhooksResult({
    ...decodeJsonObject(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });

const confirm = (
  context: WebhooksStoreContext,
  request: ChangeConfirmRequest,
): WebhooksResult => {
  const existing = findPersistedCommand(
    context.database,
    confirmIdentity(context.actorId, request),
  );
  return resultFromCommand(
    request.parameters.commandId,
    existing ?? commitChange(context, request),
  );
};

/** Cursors name the last row's sequence; a malformed cursor fails closed. */
const afterSequence = (cursor: string | undefined): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined)
    throw webhooksConflict("The webhook list cursor is invalid.");
  return BigInt(match[1]);
};

const pageOf = <TRow>(
  rows: readonly TRow[],
  limit: number,
  sequenceOf: (row: TRow) => bigint,
) => {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    nextCursor:
      rows.length > limit && last !== undefined
        ? `cursor_${sequenceOf(last).toString()}`
        : undefined,
    visible,
  };
};

const listWebhooks = (
  context: WebhooksStoreContext,
  request: Extract<WebhooksRequest, { method: "webhooks.list" }>,
): WebhooksListResult => {
  const { afterCursor, limit } = request.parameters;
  const { nextCursor, visible } = pageOf(
    listWebhookRows(context.database, {
      afterSequence: afterSequence(afterCursor),
      limit,
    }),
    limit,
    webhookSequence,
  );
  return {
    items: visible.map((row) => webhookFromRow(row)),
    method: "webhooks.list",
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
};

const listDeliveries = (
  context: WebhooksStoreContext,
  request: Extract<WebhooksRequest, { method: "webhooks.deliveries" }>,
): WebhooksDeliveriesResult => {
  const { afterCursor, failedOnly, limit, webhookId } = request.parameters;
  const { nextCursor, visible } = pageOf(
    listDeliveryRows(context.database, {
      afterSequence: afterSequence(afterCursor),
      failedOnly: failedOnly === true,
      limit,
      webhookId: webhookId ?? "",
    }),
    limit,
    deliverySequence,
  );
  return {
    items: visible.map((row) => deliveryFromRow(row)),
    method: "webhooks.deliveries",
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
};

export const executeWebhooksStoreRequest = (
  context: WebhooksStoreContext,
  raw: WebhooksRequest,
): WebhooksResult => {
  const request = parseWebhooksRequest(raw);
  switch (request.method) {
    case "webhooks.list":
      return parseWebhooksResult(listWebhooks(context, request));
    case "webhooks.deliveries":
      return parseWebhooksResult(listDeliveries(context, request));
    case "webhooks.change.preview":
      return previewChange(context, request);
    case "webhooks.change.confirm":
      return confirm(context, request);
  }
};
