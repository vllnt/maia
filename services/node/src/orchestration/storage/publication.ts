import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
  MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX,
  MAX_ORCHESTRATION_MAILBOX_CONTENT_BYTES,
  MAX_ORCHESTRATION_RUN_MESSAGE_CONTENT_BYTES,
  ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { advanceSignedSqliteInteger } from "../../storage/journal/index.js";

import { readMailboxForOwner } from "./aggregate.js";
import { requireOneChange, updateAggregateRevision } from "./authority.js";
import { type MailboxRow, readRunRow, type RunRow } from "./rows.js";
import {
  id,
  ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
  type OrchestrationDatabase,
} from "./storage.js";

export type PublishMessageInput = {
  readonly body: string;
  readonly deliveryId?: string;
  readonly messageId?: string;
  readonly owner: { readonly id: string; readonly kind: "dispatch" | "run" };
  readonly questionId?: string;
  readonly runId: string;
  readonly subject: string;
  readonly type: "dispatch" | "dispatch-settled" | "question" | "reply";
};

export type PreparedOrchestrationPublication = {
  readonly contentBytes: number;
  readonly deliveryId: string;
  readonly digest: string;
  readonly input: PublishMessageInput;
  readonly mailbox: MailboxRow;
  readonly messageId: string;
  readonly nextMailboxRevision: bigint;
  readonly nextSequence: bigint;
  readonly recordedAt: string;
  readonly run: RunRow;
};

const requirePublicationCapacity = (
  mailbox: MailboxRow,
  run: RunRow,
  contentBytes: number,
): void => {
  if (
    mailbox.deliveryCount >= BigInt(MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX) ||
    mailbox.contentBytes + BigInt(contentBytes) >
      BigInt(MAX_ORCHESTRATION_MAILBOX_CONTENT_BYTES) ||
    run.messageContentBytes + BigInt(contentBytes) >
      BigInt(MAX_ORCHESTRATION_RUN_MESSAGE_CONTENT_BYTES)
  ) {
    throw makeNodeRuntimeError(
      "mailbox_saturated",
      "The orchestration Mailbox durable quota is saturated.",
      true,
    );
  }
};

const publicationDigest = (input: PublishMessageInput): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
        input.runId,
        input.owner.kind,
        input.owner.id,
        input.type,
        input.subject,
        input.body,
        input.questionId ?? "",
      ]),
    )
    .digest("hex");

export const prepareOrchestrationPublication = (
  database: OrchestrationDatabase,
  input: PublishMessageInput,
  recordedAt: string,
): PreparedOrchestrationPublication => {
  const mailbox = readMailboxForOwner(database, input.runId, input.owner);
  const run = readRunRow(database, input.runId);
  const contentBytes =
    Buffer.byteLength(input.subject, "utf8") +
    Buffer.byteLength(input.body, "utf8");
  requirePublicationCapacity(mailbox, run, contentBytes);
  return {
    contentBytes,
    deliveryId: input.deliveryId ?? id("delivery"),
    digest: publicationDigest(input),
    input,
    mailbox,
    messageId: input.messageId ?? id("message"),
    nextMailboxRevision: advanceSignedSqliteInteger(mailbox.revision),
    nextSequence: advanceSignedSqliteInteger(mailbox.headSequence),
    recordedAt,
    run,
  };
};

const insertPublishedMessageSql = `INSERT INTO orchestration_messages(
  message_id, run_id, sender_kind, sender_run_id, sender_actor_id,
  recipient_kind, recipient_id, recipient_mailbox_id, message_type,
  subject, body, question_id, content_bytes, content_digest, created_at
) VALUES (?, ?, 'run-coordinator', ?, 'actor_local_user', ?, ?, ?, ?, ?, ?,
  CASE WHEN ? = '' THEN NULL ELSE ? END, ?, ?, ?)`;

const insertPublishedMessage = (
  database: OrchestrationDatabase,
  publication: PreparedOrchestrationPublication,
): void => {
  const questionId = publication.input.questionId ?? "";
  database
    .prepare(insertPublishedMessageSql)
    .run(
      publication.messageId,
      publication.input.runId,
      publication.input.runId,
      publication.input.owner.kind,
      publication.input.owner.id,
      publication.mailbox.id,
      publication.input.type,
      publication.input.subject,
      publication.input.body,
      questionId,
      questionId,
      publication.contentBytes,
      publication.digest,
      publication.recordedAt,
    );
};

const insertPublishedDelivery = (
  database: OrchestrationDatabase,
  publication: PreparedOrchestrationPublication,
): void => {
  database
    .prepare(
      `INSERT INTO orchestration_deliveries(
        delivery_id, mailbox_id, message_id, mailbox_sequence, state,
        attempt_count, created_at
      ) VALUES (?, ?, ?, ?, 'pending', 0, ?)`,
    )
    .run(
      publication.deliveryId,
      publication.mailbox.id,
      publication.messageId,
      publication.nextSequence,
      publication.recordedAt,
    );
};

const advancePublishedMailbox = (
  database: OrchestrationDatabase,
  publication: PreparedOrchestrationPublication,
): void => {
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_mailboxes SET head_sequence = ?,
          delivery_count = delivery_count + 1,
          content_bytes = content_bytes + ?, revision = ?, updated_at = ?
         WHERE mailbox_id = ? AND revision = ?`,
      )
      .run(
        publication.nextSequence,
        publication.contentBytes,
        publication.nextMailboxRevision,
        publication.recordedAt,
        publication.mailbox.id,
        publication.mailbox.revision,
      ),
    "The Mailbox changed before publication.",
  );
  updateAggregateRevision(database, {
    aggregateId: publication.mailbox.id,
    aggregateType: ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
    revision: publication.nextMailboxRevision,
  });
};

const chargePublishedRun = (
  database: OrchestrationDatabase,
  publication: PreparedOrchestrationPublication,
): void => {
  requireOneChange(
    database
      .prepare(
        `UPDATE orchestration_runs
         SET message_content_bytes = message_content_bytes + ?
         WHERE run_id = ? AND message_content_bytes = ?`,
      )
      .run(
        publication.contentBytes,
        publication.run.id,
        publication.run.messageContentBytes,
      ),
    "The Run content quota changed before publication.",
  );
};

export const persistOrchestrationPublication = (
  database: OrchestrationDatabase,
  publication: PreparedOrchestrationPublication,
): string => {
  insertPublishedMessage(database, publication);
  insertPublishedDelivery(database, publication);
  advancePublishedMailbox(database, publication);
  chargePublishedRun(database, publication);
  return publication.deliveryId;
};

export const publishMessage = (
  database: OrchestrationDatabase,
  input: PublishMessageInput,
  recordedAt: string,
): string => {
  const publication = prepareOrchestrationPublication(
    database,
    input,
    recordedAt,
  );
  return persistOrchestrationPublication(database, publication);
};
