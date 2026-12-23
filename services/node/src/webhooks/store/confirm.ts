import { Buffer } from "node:buffer";

import {
  MAX_WEBHOOKS,
  WEBHOOK_AGGREGATE_TYPE,
  type WebhookChange,
  type WebhookRecord,
  type WebhooksChangePreviewResult,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import { issuedHead } from "../../events/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { countOpen, MAX_PENDING, seedNewHook } from "../engine/index.js";

import {
  changeBinding,
  type ChangeConfirmRequest,
  consumePreview,
  destinationOf,
  digestOf,
  inWriteTransaction,
  readPreview,
  requireTarget,
  webhookIdOf,
  webhooksConflict,
  type WebhooksStoreContext,
  type WebhooksWriteContext,
} from "./preview.js";
import { countActiveWebhooks, readWebhook } from "./record.js";

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const confirmIdentity = (
  actorId: string,
  request: ChangeConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    canonicalJson({
      actorId,
      change: request.parameters.change,
      commandId: request.parameters.commandId,
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

const staleProof = () =>
  webhooksConflict("The webhook confirmation no longer matches its preview.");

const destinationFor = (
  write: WebhooksWriteContext,
  change: WebhookChange,
): string =>
  change.kind === "add"
    ? destinationOf(change.spec)
    : destinationOf(
        readWebhook(write.database, webhookIdOf(write.database, change)).spec,
      );

const requireProof = (
  write: WebhooksWriteContext,
  request: ChangeConfirmRequest,
): WebhooksChangePreviewResult => {
  const { change, commandId, inputDigest, proof } = request.parameters;
  const preview = readPreview(write.database, proof);
  if (
    preview.actorId !== write.actorId ||
    preview.commandId !== commandId ||
    preview.inputDigest !== inputDigest ||
    canonicalJson(preview.change) !== canonicalJson(change) ||
    write.now < preview.issuedAt ||
    write.now >= preview.expiresAt
  )
    throw staleProof();
  if (
    inputDigest !==
    digestOf(
      changeBinding(write.actorId, {
        change,
        commandId,
        destination: destinationFor(write, change),
        webhookId: preview.webhookId,
      }),
    )
  )
    throw staleProof();
  return preview;
};

const advance = (
  write: WebhooksWriteContext,
  current: WebhookRecord,
  state: "active" | "removed",
): void => {
  write.database
    .prepare(
      "UPDATE webhooks SET revision = ?, state = ?, updated_at = ? WHERE webhook_id = ?",
    )
    .run(
      advanceSignedSqliteInteger(BigInt(current.revision)),
      state,
      write.now,
      current.id,
    );
};

const newDeliveryId = (write: WebhooksWriteContext): string =>
  `delivery_${Buffer.from(write.randomBytes(16)).toString("hex")}`;

const insertDelivery = (
  write: WebhooksWriteContext,
  input: {
    readonly deliveryId: string;
    readonly eventId: string;
    readonly kind: string;
    readonly webhookId: string;
  },
): void => {
  write.database
    .prepare(
      `INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state,
         attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`,
    )
    .run(
      input.deliveryId,
      input.webhookId,
      input.eventId,
      input.kind,
      write.now,
      write.now,
    );
};

type Applied = { readonly deliveryId?: string; readonly webhookId: string };
type Targeted = Exclude<WebhookChange, { kind: "add" }>;

const addWebhook = (
  write: WebhooksWriteContext,
  input: { readonly spec: unknown; readonly webhookId: string },
): Applied => {
  const { actorId, database, now } = write;
  // Previews check the cap too, but two open previews can both pass it.
  if (countActiveWebhooks(database) >= MAX_WEBHOOKS)
    throw webhooksConflict("The Node holds the most webhooks it allows.");
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor,
         start_sequence, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, '',
         ?, ?, ?)`,
    )
    .run(
      input.webhookId,
      actorId,
      canonicalJson(input.spec),
      issuedHead(database),
      now,
      now,
    );
  // The notes start complete, so a Session that started before a prune still ends once.
  seedNewHook(database, input.webhookId);
  return { webhookId: input.webhookId };
};

/** A removal deletes the hook's deliveries; the hook row stays as evidence. */
const removeWebhook = (
  write: WebhooksWriteContext,
  current: WebhookRecord,
): Applied => {
  write.database
    .prepare("DELETE FROM webhook_deliveries WHERE webhook_id = ?")
    .run(current.id);
  write.database
    .prepare("DELETE FROM webhook_approvals WHERE webhook_id = ?")
    .run(current.id);
  write.database
    .prepare("DELETE FROM webhook_session_running WHERE webhook_id = ?")
    .run(current.id);
  advance(write, current, "removed");
  return { webhookId: current.id };
};

/** A send the user asks for joins the same queue, so it obeys the same cap. */
const requireRoom = (write: WebhooksWriteContext, webhookId: string): void => {
  if (countOpen(write.database, webhookId) >= MAX_PENDING)
    throw webhooksConflict("The webhook already holds the most waiting sends.");
};

const queueTest = (
  write: WebhooksWriteContext,
  current: WebhookRecord,
): Applied => {
  requireRoom(write, current.id);
  const deliveryId = newDeliveryId(write);
  insertDelivery(write, {
    deliveryId,
    eventId: `evt_test_${deliveryId.slice(9)}`,
    kind: "webhook.test",
    webhookId: current.id,
  });
  advance(write, current, "active");
  return { deliveryId, webhookId: current.id };
};

const requeue = (
  write: WebhooksWriteContext,
  input: { readonly current: WebhookRecord; readonly deliveryId: string },
): Applied => {
  requireRoom(write, input.current.id);
  write.database
    .prepare(
      `UPDATE webhook_deliveries SET state = 'pending', attempts = 0,
         next_attempt_at = NULL, error_class = NULL, updated_at = ?
       WHERE delivery_id = ?`,
    )
    .run(write.now, input.deliveryId);
  advance(write, input.current, "active");
  return { deliveryId: input.deliveryId, webhookId: input.current.id };
};

/** The revision the preview named must still be the latest and active: the compare-and-set. */
const applyTargeted = (
  write: WebhooksWriteContext,
  change: Targeted,
): Applied => {
  const current = requireTarget(write.database, change);
  if (write.now < current.updatedAt)
    throw webhooksConflict(
      "The webhook changed before the change was persisted.",
    );
  switch (change.kind) {
    case "redeliver":
      return requeue(write, { current, deliveryId: change.deliveryId });
    case "remove":
      return removeWebhook(write, current);
    case "test":
      return queueTest(write, current);
  }
};

/** Applies the change the preview named and answers the delivery it queued, if any. */
const persistChange = (
  write: WebhooksWriteContext,
  preview: WebhooksChangePreviewResult,
): Applied =>
  preview.change.kind === "add"
    ? addWebhook(write, {
        spec: preview.change.spec,
        webhookId: preview.webhookId,
      })
    : applyTargeted(write, preview.change);

const EVENT_TYPE = {
  add: "webhook.added",
  redeliver: "webhook.redelivered",
  remove: "webhook.removed",
  test: "webhook.tested",
} as const;

const resultJson = (
  write: WebhooksWriteContext,
  request: ChangeConfirmRequest,
  applied: Applied,
): string => {
  const { change, commandId, inputDigest } = request.parameters;
  return JSON.stringify({
    actorId: write.actorId,
    commandId,
    ...(applied.deliveryId === undefined
      ? {}
      : { deliveryId: applied.deliveryId }),
    inputDigest,
    kind: change.kind,
    method: request.method,
    webhook: readWebhook(write.database, applied.webhookId),
  });
};

const changeCommand = (
  write: WebhooksWriteContext,
  request: ChangeConfirmRequest,
  applied: Applied,
) => {
  const webhook = readWebhook(write.database, applied.webhookId);
  return {
    ...confirmIdentity(write.actorId, request),
    aggregateId: webhook.id,
    aggregateType: WEBHOOK_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      revision: webhook.revision,
      state: webhook.state,
      webhookId: webhook.id,
    }),
    eventType: EVENT_TYPE[request.parameters.change.kind],
    resultJson: resultJson(write, request, applied),
    targetId: webhook.id,
    targetType: WEBHOOK_AGGREGATE_TYPE,
  };
};

/** One transaction checks the proof, applies the change and records the receipt and event. */
export const commitChange = (
  context: WebhooksStoreContext,
  request: ChangeConfirmRequest,
): PersistedCommandResult =>
  inWriteTransaction(context, (write) => {
    const preview = requireProof(write, request);
    const applied = persistChange(write, preview);
    consumePreview(write.database, request.parameters.proof);
    return commitCommandInCurrentTransaction(
      write.database,
      changeCommand(write, request, applied),
      write.now,
    );
  });
