import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  WebhookChange,
  WebhooksChangePreviewResult,
} from "@maiaos/protocol";
import { MAX_WEBHOOKS } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../../canonical-json/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import { parseWebhooksResult, type WebhooksRequest } from "./contract.js";
import {
  countActiveWebhooks,
  countDeliveries,
  readDelivery,
  readWebhook,
} from "./record.js";

/**
 * `randomBytes` mints webhook IDs, so a test can make them predictable.
 * `proofKey` keys the proofs; the Node makes it once and never stores it.
 * Call `sampleNow` once a write holds the SQLite lock, never while it waits.
 */
export type WebhooksStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly proofKey: Uint8Array;
  readonly randomBytes: (size: number) => Uint8Array;
  readonly sampleNow: () => string;
};

export type WebhooksWriteContext = Omit<WebhooksStoreContext, "sampleNow"> & {
  readonly now: string;
};

export type ChangePreviewRequest = Extract<
  WebhooksRequest,
  { method: "webhooks.change.preview" }
>;
export type ChangeConfirmRequest = Extract<
  WebhooksRequest,
  { method: "webhooks.change.confirm" }
>;

const previewTtlMs = 30_000;
const maximumPreviews = 256;

export const webhooksConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

/**
 * The exact intent a confirmation must repeat: the action, the hook and its
 * revision, the destination, the actor and the command. A new webhook binds
 * the ID the Node chose.
 */
export const changeBinding = (
  actorId: string,
  input: {
    readonly change: WebhookChange;
    readonly commandId: string;
    readonly destination: string;
    readonly webhookId: string;
  },
) => ({
  actorId,
  change: input.change,
  commandId: input.commandId,
  destination: input.destination,
  method: "webhooks.change.confirm",
  webhookId: input.webhookId,
});

export const digestOf = (binding: unknown): string =>
  `sha256:${hash(canonicalJson(binding))}`;

const openPreviewRowSchema = Schema.Struct({
  previewJson: Schema.fromJsonString(
    Schema.Struct({
      change: Schema.Unknown,
      expiresAt: Schema.String,
      issuedAt: Schema.String,
      webhookId: Schema.String,
    }),
  ),
});
type OpenPreview = (typeof openPreviewRowSchema.Type)["previewJson"];

/** The destination a change targets: its spec's address, secret variable and reach. */
const destinationOf = (spec: {
  readonly allowPrivate: boolean;
  readonly secretEnv: string;
  readonly url: string;
}): string => `sha256:${hash(canonicalJson(spec))}`;

const proofFor = (
  key: Uint8Array,
  input: { readonly expiresAt: string; readonly inputDigest: string },
): string =>
  createHmac("sha256", key)
    .update(`${input.inputDigest}\n${input.expiresAt}`)
    .digest("base64url");

const windowOf = (
  context: WebhooksWriteContext,
  open: OpenPreview | undefined,
) =>
  open === undefined
    ? {
        expiresAt: new Date(
          Date.parse(context.now) + previewTtlMs,
        ).toISOString(),
        issuedAt: context.now,
      }
    : { expiresAt: open.expiresAt, issuedAt: open.issuedAt };

type Target = {
  readonly current?: ReturnType<typeof readWebhook>;
  readonly deletesDeliveries?: number;
  readonly destination: string;
  readonly webhookId: string;
};

/** The webhook a change names, or for a redelivery the one that owns the delivery. */
export const webhookIdOf = (
  database: DatabaseSync,
  change: Exclude<WebhookChange, { kind: "add" }>,
): string => {
  if (change.kind !== "redeliver") return change.webhookId;
  const delivery = readDelivery(database, change.deliveryId);
  if (delivery === undefined)
    throw webhooksConflict("That delivery cannot be sent again.");
  return delivery.webhookId;
};

/** The hook a remove, test or redeliver targets: active, at the expected revision. */
export const requireTarget = (
  database: DatabaseSync,
  change: Exclude<WebhookChange, { kind: "add" }>,
) => {
  const current = readWebhook(database, webhookIdOf(database, change));
  if (
    current.state !== "active" ||
    current.revision !== change.expectedRevision
  )
    throw webhooksConflict("The webhook is not active at that revision.");
  if (change.kind === "redeliver") {
    const delivery = readDelivery(database, change.deliveryId);
    if (
      delivery?.webhookId !== current.id ||
      !["dead", "delivered", "denied", "expired"].includes(delivery.state)
    )
      throw webhooksConflict("That delivery cannot be sent again.");
  }
  return current;
};

const targetOf = (
  context: WebhooksWriteContext,
  change: WebhookChange,
  reserved: string | undefined,
): Target => {
  const { database } = context;
  if (change.kind === "add") {
    if (countActiveWebhooks(database) >= MAX_WEBHOOKS)
      throw webhooksConflict("The Node holds the most webhooks it allows.");
    return {
      destination: destinationOf(change.spec),
      webhookId:
        reserved ??
        `hook_${Buffer.from(context.randomBytes(16)).toString("hex")}`,
    };
  }
  const current = requireTarget(database, change);
  return {
    current,
    destination: destinationOf(current.spec),
    webhookId: current.id,
    ...(change.kind === "remove"
      ? { deletesDeliveries: countDeliveries(database, current.id) }
      : {}),
  };
};

const makePreview = (
  context: WebhooksWriteContext,
  request: ChangePreviewRequest,
  open: OpenPreview | undefined,
): WebhooksChangePreviewResult => {
  const { change, commandId } = request.parameters;
  const { destination, ...shown } = targetOf(context, change, open?.webhookId);
  const binding = {
    change,
    commandId,
    destination,
    webhookId: shown.webhookId,
  };
  const inputDigest = digestOf(changeBinding(context.actorId, binding));
  const { expiresAt, issuedAt } = windowOf(context, open);
  const value = parseWebhooksResult({
    ...shown,
    actorId: context.actorId,
    change,
    commandId,
    expiresAt,
    inputDigest,
    issuedAt,
    method: "webhooks.change.preview",
    proof: proofFor(context.proofKey, { expiresAt, inputDigest }),
  });
  if (value.method !== "webhooks.change.preview")
    throw webhooksConflict("The webhook preview is invalid.");
  return value;
};

const openPreview = (context: WebhooksWriteContext, commandId: string) => {
  const row = context.database
    .prepare(
      "SELECT preview_json AS previewJson FROM webhook_previews WHERE actor_id = ? AND command_id = ?",
    )
    .get(context.actorId, commandId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(openPreviewRowSchema)(row).previewJson;
};

const requireRoom = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly isRetry: boolean },
): void => {
  if (
    (!input.isRetry &&
      database
        .prepare("SELECT 1 FROM webhook_previews LIMIT ?")
        .all(maximumPreviews).length >= maximumPreviews) ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(input.commandId) !== undefined
  )
    throw webhooksConflict(
      "The webhook command or preview capacity is exhausted.",
    );
};

const retainPreview = (
  database: DatabaseSync,
  input: {
    readonly isRetry: boolean;
    readonly value: WebhooksChangePreviewResult;
  },
): void => {
  const { isRetry, value } = input;
  requireRoom(database, { commandId: value.commandId, isRetry });
  const { proof, ...stored } = value;
  database
    .prepare(
      `INSERT INTO webhook_previews(actor_id, command_id, proof_digest, preview_json, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(actor_id, command_id) DO UPDATE SET
         proof_digest = excluded.proof_digest,
         preview_json = excluded.preview_json,
         expires_at = excluded.expires_at`,
    )
    .run(
      value.actorId,
      value.commandId,
      hash(proof),
      JSON.stringify(stored),
      value.expiresAt,
    );
};

/** Samples the clock once the write lock exists, so the time never predates the lock. */
export const inWriteTransaction = <TValue>(
  context: WebhooksStoreContext,
  body: (write: WebhooksWriteContext) => TValue,
): TValue => {
  const { sampleNow, ...fixed } = context;
  return inImmediateTransaction(fixed.database, () =>
    body({ ...fixed, now: sampleNow() }),
  );
};

/**
 * One actor and command fix one preview. The same change gets the same reply
 * until the preview expires; a different change under that command ID fails.
 */
export const previewChange = (
  context: WebhooksStoreContext,
  request: ChangePreviewRequest,
): WebhooksChangePreviewResult =>
  inWriteTransaction(context, (write) => {
    const { change, commandId } = request.parameters;
    write.database
      .prepare("DELETE FROM webhook_previews WHERE expires_at <= ?")
      .run(write.now);
    const open = openPreview(write, commandId);
    if (
      open !== undefined &&
      canonicalJson(open.change) !== canonicalJson(change)
    )
      throw webhooksConflict(
        "The command ID was already used for a different webhook change.",
      );
    const value = makePreview(write, request, open);
    retainPreview(write.database, { isRetry: open !== undefined, value });
    return value;
  });

/** Reads the stored preview a proof names; an unknown or reused proof fails closed. */
export const readPreview = (
  database: DatabaseSync,
  proof: string,
): WebhooksChangePreviewResult => {
  const row = database
    .prepare(
      "SELECT preview_json AS previewJson FROM webhook_previews WHERE proof_digest = ?",
    )
    .get(hash(proof));
  if (row === undefined)
    throw webhooksConflict(
      "The webhook confirmation no longer matches its preview.",
    );
  const { previewJson } = Schema.decodeUnknownSync(
    Schema.Struct({ previewJson: Schema.String }),
  )(row);
  const value = parseWebhooksResult({
    ...decodeJsonObject(previewJson),
    proof,
  });
  if (value.method !== "webhooks.change.preview")
    throw webhooksConflict("The webhook preview is invalid.");
  return value;
};

export const consumePreview = (database: DatabaseSync, proof: string): void => {
  if (
    database
      .prepare("DELETE FROM webhook_previews WHERE proof_digest = ?")
      .run(hash(proof))
      .changes.toString() !== "1"
  )
    throw webhooksConflict(
      "The webhook confirmation no longer matches its preview.",
    );
};

export { destinationOf };
