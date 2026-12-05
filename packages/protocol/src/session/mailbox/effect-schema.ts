import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";

import {
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
} from "./policy.js";

/*
 * A Session's mailbox: direct Messages between Sessions, their deliveries,
 * and the parameters and results of `session.message.send`,
 * `session.inbox.check` and `session.inbox.ack`.
 */

const utf8 = new TextEncoder();
const mailboxTextEffectSchema = (maximum: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        !value.includes("\0") &&
        utf8.encode(value).byteLength >= 1 &&
        utf8.encode(value).byteLength <= maximum,
      { expected },
    ),
  );
const mailboxSubjectEffectSchema = mailboxTextEffectSchema(
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
  "a non-NUL subject encoded as 1 to 128 UTF-8 bytes",
);
const mailboxBodyEffectSchema = mailboxTextEffectSchema(
  MAX_SESSION_MESSAGE_BODY_BYTES,
  "a non-NUL body encoded as 1 to 4096 UTF-8 bytes",
);

const revisionEffectSchema = aggregateRevisionEffectSchema;

export const sessionMessageSendParametersEffectSchema = Schema.Struct({
  body: mailboxBodyEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  recipientSessionId: protocolIdentifierEffectSchema,
  subject: mailboxSubjectEffectSchema,
});

export const sessionInboxCheckParametersEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_SESSION_INBOX_CHECK_LIMIT),
    ),
  ),
});

export const sessionInboxAckParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  deliveryId: protocolIdentifierEffectSchema,
  expectedMailboxRevision: revisionEffectSchema,
});

export const sessionMailboxEffectSchema = Schema.Struct({
  contentBytes: revisionEffectSchema,
  createdAt: recordedAtEffectSchema,
  deliveryCount: revisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(1),
  sessionId: protocolIdentifierEffectSchema,
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (mailbox) =>
      BigInt(mailbox.contentBytes) <= 1_048_576n &&
      BigInt(mailbox.deliveryCount) <= 256n,
    { expected: "a Session mailbox within durable record and byte quotas" },
  ),
);

const sessionMessageStructEffectSchema = Schema.Struct({
  body: mailboxBodyEffectSchema,
  createdAt: recordedAtEffectSchema,
  digest: Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  id: protocolIdentifierEffectSchema,
  recipientSessionId: protocolIdentifierEffectSchema,
  schemaVersion: Schema.Literal(1),
  senderSessionId: protocolIdentifierEffectSchema,
  subject: mailboxSubjectEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});
export const sessionMessageEffectSchema =
  sessionMessageStructEffectSchema.check(
    Schema.makeFilter(
      (message) => message.senderSessionId !== message.recipientSessionId,
      { expected: "a direct Message between distinct Sessions" },
    ),
  );

const sessionDeliveryBaseFields = {
  attemptCount: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(65_535),
  ),
  createdAt: recordedAtEffectSchema,
  firstCheckedAt: Schema.optional(recordedAtEffectSchema),
  id: protocolIdentifierEffectSchema,
  lastCheckedAt: Schema.optional(recordedAtEffectSchema),
  mailboxId: protocolIdentifierEffectSchema,
  message: sessionMessageEffectSchema,
  sequence: revisionEffectSchema,
} as const;
const pendingSessionDeliveryEffectSchema = Schema.Struct({
  ...sessionDeliveryBaseFields,
  state: Schema.Literal("pending"),
});
const acknowledgedSessionDeliveryEffectSchema = Schema.Struct({
  ...sessionDeliveryBaseFields,
  acknowledgedAt: recordedAtEffectSchema,
  acknowledgingSessionId: protocolIdentifierEffectSchema,
  state: Schema.Literal("acknowledged"),
});
export const sessionDeliveryEffectSchema = Schema.Union([
  pendingSessionDeliveryEffectSchema,
  acknowledgedSessionDeliveryEffectSchema,
]);

const hasStrictFifoSequences = (
  deliveries: readonly { readonly id: string; readonly sequence: string }[],
): boolean =>
  deliveries.every(
    (delivery, index) =>
      deliveries.findIndex((other) => other.id === delivery.id) === index &&
      (index === 0 ||
        BigInt(deliveries[index - 1]?.sequence ?? "0") <
          BigInt(delivery.sequence)),
  );

const deliveryMatchesMailbox = (
  delivery: typeof sessionDeliveryEffectSchema.Type,
  mailbox: typeof sessionMailboxEffectSchema.Type,
): boolean =>
  delivery.mailboxId === mailbox.id &&
  delivery.message.recipientSessionId === mailbox.sessionId &&
  delivery.message.workspaceId === mailbox.workspaceId;

export const sessionInboxCheckResultEffectSchema = Schema.Struct({
  content: Schema.Literal("untrusted_peer"),
  deliveries: Schema.Array(pendingSessionDeliveryEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_INBOX_CHECK_LIMIT),
  ),
  mailbox: sessionMailboxEffectSchema,
  method: Schema.Literal("session.inbox.check"),
}).check(
  Schema.makeFilter(
    (result) =>
      hasStrictFifoSequences(result.deliveries) &&
      result.deliveries.every((delivery) =>
        deliveryMatchesMailbox(delivery, result.mailbox),
      ),
    { expected: "pending Session deliveries matching their mailbox" },
  ),
);

export const sessionMessageSendResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  deliveryId: protocolIdentifierEffectSchema,
  mailboxId: protocolIdentifierEffectSchema,
  message: sessionMessageEffectSchema,
  method: Schema.Literal("session.message.send"),
  receipt: commandReceiptEffectSchema,
  sequence: revisionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session-mailbox" &&
      result.receipt.target.id === result.mailboxId,
    { expected: "a Session send receipt matching its mailbox" },
  ),
);

export const sessionInboxAckResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  deliveryRecord: acknowledgedSessionDeliveryEffectSchema,
  mailboxId: protocolIdentifierEffectSchema,
  mailboxRevision: revisionEffectSchema,
  method: Schema.Literal("session.inbox.ack"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.deliveryRecord.mailboxId === result.mailboxId &&
      result.receipt.aggregateRevision === result.mailboxRevision &&
      result.receipt.method === result.method &&
      result.receipt.target.type === "session-mailbox" &&
      result.receipt.target.id === result.mailboxId,
    { expected: "an acknowledged Session delivery matching its receipt" },
  ),
);
