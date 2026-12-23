import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  WEBHOOK_SCHEMA_VERSION,
  type WebhookDelivery,
  webhookDeliverySchema,
  type WebhookRecord,
  webhookRecordSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { decodeJsonObject } from "../../canonical-json/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const webhookRowSchema = Schema.Struct({
  actorId: Schema.String,
  createdAt: Schema.String,
  droppedParked: Schema.BigInt,
  gapOldest: Schema.NullOr(Schema.String),
  gapResets: Schema.BigInt,
  id: Schema.String,
  lastErrorClass: Schema.NullOr(Schema.String),
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  specJson: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeWebhookRow = Schema.decodeUnknownSync(webhookRowSchema);

const deliveryRowSchema = Schema.Struct({
  attempts: Schema.BigInt,
  createdAt: Schema.String,
  errorClass: Schema.NullOr(Schema.String),
  eventId: Schema.String,
  id: Schema.String,
  kind: Schema.String,
  nextAttemptAt: Schema.NullOr(Schema.String),
  sequence: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
  webhookId: Schema.String,
});
const decodeDeliveryRow = Schema.decodeUnknownSync(deliveryRowSchema);

const WEBHOOK_SELECT = `SELECT sequence, webhook_id AS id, actor_id AS actorId,
  spec_json AS specJson, state, revision, dropped_parked AS droppedParked,
  gap_oldest AS gapOldest, gap_resets AS gapResets,
  last_error_class AS lastErrorClass, created_at AS createdAt,
  updated_at AS updatedAt FROM webhooks`;
const DELIVERY_SELECT = `SELECT sequence, delivery_id AS id,
  webhook_id AS webhookId, event_id AS eventId, kind, state, attempts,
  next_attempt_at AS nextAttemptAt, error_class AS errorClass,
  created_at AS createdAt, updated_at AS updatedAt FROM webhook_deliveries`;

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

/** Decodes one webhook row; a malformed row fails closed. */
export const webhookFromRow = (row: unknown): WebhookRecord => {
  const {
    droppedParked,
    gapOldest,
    gapResets,
    lastErrorClass,
    revision,
    sequence: _s,
    specJson,
    ...value
  } = decodeWebhookRow(row);
  return webhookRecordSchema.parse({
    ...value,
    droppedParked: Number(droppedParked),
    ...(gapOldest === null ? {} : { gapOldest }),
    gapResets: Number(gapResets),
    ...(lastErrorClass === null ? {} : { lastErrorClass }),
    revision: revision.toString(),
    schemaVersion: WEBHOOK_SCHEMA_VERSION,
    spec: decodeJsonObject(specJson),
  });
};

export const webhookSequence = (row: unknown): bigint =>
  decodeWebhookRow(row).sequence;

export const deliveryFromRow = (row: unknown): WebhookDelivery => {
  const {
    attempts,
    errorClass,
    nextAttemptAt,
    sequence: _s,
    ...value
  } = decodeDeliveryRow(row);
  return webhookDeliverySchema.parse({
    ...value,
    attempts: Number(attempts),
    ...(errorClass === null ? {} : { errorClass }),
    ...(nextAttemptAt === null ? {} : { nextAttemptAt }),
  });
};

export const deliverySequence = (row: unknown): bigint =>
  decodeDeliveryRow(row).sequence;

export const notFound = () =>
  makeNodeRuntimeError("resource_not_found", "The webhook was not found.");

export const readWebhook = (
  database: DatabaseSync,
  webhookId: string,
): WebhookRecord => {
  const row = statement(database, `${WEBHOOK_SELECT} WHERE webhook_id = ?`).get(
    webhookId,
  );
  if (row === undefined) throw notFound();
  return webhookFromRow(row);
};

/** Active and removed webhooks, oldest first. */
export const listWebhookRows = (
  database: DatabaseSync,
  input: { readonly afterSequence: bigint; readonly limit: number },
): readonly unknown[] =>
  statement(
    database,
    `${WEBHOOK_SELECT} WHERE sequence > ? ORDER BY sequence LIMIT ?`,
  ).all(input.afterSequence, input.limit + 1);

export const listDeliveryRows = (
  database: DatabaseSync,
  input: {
    readonly afterSequence: bigint;
    readonly failedOnly: boolean;
    readonly limit: number;
    readonly webhookId: string;
  },
): readonly unknown[] =>
  statement(
    database,
    `${DELIVERY_SELECT} WHERE sequence > ? AND (? = '' OR webhook_id = ?)
       AND (? = 0 OR state IN ('dead', 'denied', 'expired'))
     ORDER BY sequence LIMIT ?`,
  ).all(
    input.afterSequence,
    input.webhookId,
    input.webhookId,
    input.failedOnly ? 1 : 0,
    input.limit + 1,
  );

export const readDelivery = (
  database: DatabaseSync,
  deliveryId: string,
): undefined | WebhookDelivery => {
  const row = statement(
    database,
    `${DELIVERY_SELECT} WHERE delivery_id = ?`,
  ).get(deliveryId);
  return row === undefined ? undefined : deliveryFromRow(row);
};

export const countDeliveries = (
  database: DatabaseSync,
  webhookId: string,
): number =>
  Number(
    Schema.decodeUnknownSync(Schema.Struct({ count: Schema.BigInt }))(
      statement(
        database,
        "SELECT COUNT(*) AS count FROM webhook_deliveries WHERE webhook_id = ?",
      ).get(webhookId),
    ).count,
  );

export const countActiveWebhooks = (database: DatabaseSync): number =>
  Number(
    Schema.decodeUnknownSync(Schema.Struct({ count: Schema.BigInt }))(
      statement(
        database,
        "SELECT COUNT(*) AS count FROM webhooks WHERE state = 'active'",
      ).get(),
    ).count,
  );
