import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_INBOX_CHECK_RESULT_BYTES,
  MAX_SESSION_MAILBOX_CONTENT_BYTES,
  MAX_SESSION_MAILBOX_DELIVERIES,
  SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE,
  type SessionDelivery,
  sessionDeliverySchema,
  type SessionInboxAckParameters,
  sessionInboxAckParametersSchema,
  type SessionInboxAckResult,
  sessionInboxAckResultSchema,
  type SessionInboxCheckParameters,
  sessionInboxCheckParametersSchema,
  type SessionInboxCheckResult,
  sessionInboxCheckResultSchema,
  type SessionMailbox,
  sessionMailboxSchema,
  type SessionMessageSendParameters,
  sessionMessageSendParametersSchema,
  type SessionMessageSendResult,
  sessionMessageSendResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { requireMessageAdmission } from "../../../session-guard/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { statementWithBigInts } from "../record/index.js";

const MAILBOX_AGGREGATE_TYPE = "session-mailbox";
const LOCAL_USER_ACTOR_ID = "actor_local_user";
const MAX_DELIVERY_ATTEMPTS = 65_535n;
const id = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

const mailboxRowSchema = Schema.Struct({
  contentBytes: Schema.BigInt,
  createdAt: Schema.String,
  deliveryCount: Schema.BigInt,
  headSequence: Schema.BigInt,
  id: Schema.String,
  revision: Schema.BigInt,
  sessionId: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
});
const deliveryRowSchema = Schema.Struct({
  acknowledgedAt: Schema.NullOr(Schema.String),
  acknowledgingSessionId: Schema.NullOr(Schema.String),
  attemptCount: Schema.BigInt,
  body: Schema.String,
  createdAt: Schema.String,
  digest: Schema.String,
  firstCheckedAt: Schema.NullOr(Schema.String),
  id: Schema.String,
  lastCheckedAt: Schema.NullOr(Schema.String),
  mailboxId: Schema.String,
  messageCreatedAt: Schema.String,
  messageId: Schema.String,
  recipientSessionId: Schema.String,
  senderSessionId: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  subject: Schema.String,
  workspaceId: Schema.String,
});
type MailboxRow = typeof mailboxRowSchema.Type;
type DeliveryRow = typeof deliveryRowSchema.Type;
const decodeMailboxRow = Schema.decodeUnknownSync(mailboxRowSchema);
const decodeDeliveryRow = Schema.decodeUnknownSync(deliveryRowSchema);

const mailboxFromRow = (row: MailboxRow): SessionMailbox =>
  sessionMailboxSchema.parse({
    contentBytes: row.contentBytes.toString(),
    createdAt: row.createdAt,
    deliveryCount: row.deliveryCount.toString(),
    id: row.id,
    revision: row.revision.toString(),
    schemaVersion: 1,
    sessionId: row.sessionId,
    updatedAt: row.updatedAt,
    workspaceId: row.workspaceId,
  });

const deliveryFromRow = (row: DeliveryRow): SessionDelivery =>
  sessionDeliverySchema.parse({
    ...(row.acknowledgedAt === null
      ? {}
      : { acknowledgedAt: row.acknowledgedAt }),
    ...(row.acknowledgingSessionId === null
      ? {}
      : { acknowledgingSessionId: row.acknowledgingSessionId }),
    attemptCount: Number(row.attemptCount),
    createdAt: row.createdAt,
    ...(row.firstCheckedAt === null
      ? {}
      : { firstCheckedAt: row.firstCheckedAt }),
    id: row.id,
    ...(row.lastCheckedAt === null ? {} : { lastCheckedAt: row.lastCheckedAt }),
    mailboxId: row.mailboxId,
    message: {
      body: row.body,
      createdAt: row.messageCreatedAt,
      digest: row.digest,
      id: row.messageId,
      recipientSessionId: row.recipientSessionId,
      schemaVersion: 1,
      senderSessionId: row.senderSessionId,
      subject: row.subject,
      workspaceId: row.workspaceId,
    },
    sequence: row.sequence.toString(),
    state: row.state,
  });

const deliverySelect = `SELECT d.delivery_id AS id, d.mailbox_id AS mailboxId,
 d.mailbox_sequence AS sequence, d.state, d.attempt_count AS attemptCount,
 d.first_checked_at AS firstCheckedAt,
 d.last_checked_at AS lastCheckedAt, d.acknowledging_session_id AS acknowledgingSessionId,
 d.acknowledged_at AS acknowledgedAt, d.created_at AS createdAt,
 m.message_id AS messageId, m.sender_session_id AS senderSessionId,
 m.recipient_session_id AS recipientSessionId, m.subject, m.body,
 m.content_digest AS digest, m.created_at AS messageCreatedAt, m.workspace_id AS workspaceId
 FROM session_deliveries d JOIN session_messages m ON m.message_id = d.message_id`;

const PENDING_DELIVERIES = `(SELECT count(*) FROM session_deliveries
  WHERE mailbox_id = session_mailboxes.mailbox_id AND state = 'pending')`;
const PENDING_BYTES = `(SELECT COALESCE(sum(m.content_bytes), 0)
  FROM session_deliveries d JOIN session_messages m ON m.message_id = d.message_id
  WHERE d.mailbox_id = session_mailboxes.mailbox_id AND d.state = 'pending')`;

const readMailbox = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId: string,
): MailboxRow => {
  const row = statementWithBigInts(
    database,
    `SELECT mailbox_id AS id, session_id AS sessionId,
     workspace_id AS workspaceId, ${PENDING_DELIVERIES} AS deliveryCount,
     ${PENDING_BYTES} AS contentBytes, head_sequence AS headSequence, revision,
     created_at AS createdAt, updated_at AS updatedAt
     FROM session_mailboxes WHERE session_id = ? AND workspace_id = ?`,
  ).get(sessionId, workspaceId);
  if (row !== undefined) return decodeMailboxRow(row);
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Session mailbox was not found.",
  );
};

const receivableStates = new Set([
  "idle",
  "interrupted",
  "recovering",
  "running",
  "starting",
  "waiting-approval",
]);

const requireSession = (input: {
  readonly database: DatabaseSync;
  readonly sessionId: string;
  readonly workspaceId: string;
}): void => {
  const row = input.database
    .prepare(`SELECT 1 FROM sessions WHERE session_id = ? AND workspace_id = ?`)
    .get(input.sessionId, input.workspaceId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The exact Session and Workspace were not found.",
    );
};

const readDelivery = (database: DatabaseSync, deliveryId: string) => {
  const row = statementWithBigInts(
    database,
    `${deliverySelect} WHERE d.delivery_id = ?`,
  ).get(deliveryId);
  if (row !== undefined) return deliveryFromRow(decodeDeliveryRow(row));
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Session delivery was not found.",
  );
};

type CommandPointer = {
  readonly deliveryId: string;
  readonly mailboxId: string;
};
const pointerSchema = Schema.Struct({
  deliveryId: Schema.String,
  mailboxId: Schema.String,
});
const commandPointer = (result: PersistedCommandResult): CommandPointer => {
  try {
    return Schema.decodeUnknownSync(pointerSchema)(
      JSON.parse(result.resultJson),
    );
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Session mailbox command pointer is invalid.",
    );
  }
};

const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const sessionMessageRequestDigest = (input: {
  readonly parameters: SessionMessageSendParameters;
  readonly senderSessionId: string;
  readonly workspaceId: string;
}): string =>
  hash([
    "session.message.send",
    input.senderSessionId,
    input.workspaceId,
    input.parameters,
  ]);
export const sessionInboxAckRequestDigest = (input: {
  readonly parameters: SessionInboxAckParameters;
  readonly sessionId: string;
  readonly workspaceId: string;
}): string =>
  hash([
    "session.inbox.ack",
    input.sessionId,
    input.workspaceId,
    input.parameters,
  ]);
const contentDigest = (parameters: SessionMessageSendParameters): string =>
  hash([parameters.subject, parameters.body]);

const requireDigest = (actual: string, expected: string): void => {
  if (actual === expected) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The authenticated Session mailbox request digest is invalid.",
  );
};
/** The operator, or the Session itself as the Node names it; never another Session's actor. */
const requireMailboxActor = (actorId: string, sessionId: string): void => {
  if (actorId === LOCAL_USER_ACTOR_ID || actorId === `actor_${sessionId}`)
    return;
  throw makeNodeRuntimeError(
    "authentication_failed",
    "The Session mailbox actor is not authenticated.",
  );
};

export const createSessionMailbox = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly workspaceId: string;
  },
): void => {
  const mailboxId = id("mailbox");
  database
    .prepare(
      `INSERT INTO session_mailboxes(
         mailbox_id, session_id, workspace_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      mailboxId,
      input.sessionId,
      input.workspaceId,
      input.recordedAt,
      input.recordedAt,
    );
  database
    .prepare(
      `INSERT INTO aggregate_revisions(
         aggregate_type, aggregate_id, revision
       ) VALUES (?, ?, 1)`,
    )
    .run(MAILBOX_AGGREGATE_TYPE, mailboxId);
};

type SendCommandInput = {
  readonly command: {
    readonly actorId: string;
    readonly parameters: SessionMessageSendParameters;
    readonly requestDigest: string;
    readonly senderSessionId: string;
  };
  readonly deliveryId: string;
  readonly mailbox: MailboxRow;
};
const sendCommand = (input: SendCommandInput): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.mailbox.id,
  aggregateType: MAILBOX_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    contentBytes:
      Buffer.byteLength(input.command.parameters.subject, "utf8") +
      Buffer.byteLength(input.command.parameters.body, "utf8"),
    contentDigest: contentDigest(input.command.parameters),
    recipientSessionId: input.command.parameters.recipientSessionId,
    senderSessionId: input.command.senderSessionId,
  }),
  eventType: "session.message.sent",
  expectedRevision: input.mailbox.revision,
  method: "session.message.send",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify({
    deliveryId: input.deliveryId,
    mailboxId: input.mailbox.id,
  }),
  targetId: input.mailbox.id,
  targetType: MAILBOX_AGGREGATE_TYPE,
});

type InsertMessageInput = {
  readonly bytes: number;
  readonly database: DatabaseSync;
  readonly deliveryId: string;
  readonly mailbox: MailboxRow;
  readonly messageId: string;
  readonly parameters: SessionMessageSendParameters;
  readonly recordedAt: string;
  readonly senderSessionId: string;
  readonly workspaceId: string;
};
const insertMessageRecord = (input: InsertMessageInput): void => {
  input.database
    .prepare(
      `INSERT INTO session_messages(
         message_id, workspace_id, sender_workspace_id, sender_session_id,
         recipient_session_id, recipient_mailbox_id, subject, body,
         content_bytes, content_digest, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.messageId,
      input.mailbox.workspaceId,
      input.workspaceId,
      input.senderSessionId,
      input.parameters.recipientSessionId,
      input.mailbox.id,
      input.parameters.subject,
      input.parameters.body,
      input.bytes,
      contentDigest(input.parameters),
      input.recordedAt,
    );
};
const insertDeliveryRecord = (input: InsertMessageInput): void => {
  input.database
    .prepare(
      `INSERT INTO session_deliveries(
         delivery_id, mailbox_id, message_id, mailbox_sequence, state, created_at
       ) VALUES (?, ?, ?, ?, 'pending', ?)`,
    )
    .run(
      input.deliveryId,
      input.mailbox.id,
      input.messageId,
      input.mailbox.headSequence + 1n,
      input.recordedAt,
    );
};
const insertMessage = (input: InsertMessageInput): void => {
  insertMessageRecord(input);
  insertDeliveryRecord(input);
};

const advanceMailbox = (input: {
  readonly database: DatabaseSync;
  readonly mailbox: MailboxRow;
  readonly recordedAt: string;
}): void => {
  const changed = input.database
    .prepare(
      `UPDATE session_mailboxes
       SET delivery_count = ${PENDING_DELIVERIES}, content_bytes = ${PENDING_BYTES},
         head_sequence = ?, revision = revision + 1, updated_at = ?
       WHERE mailbox_id = ? AND revision = ?`,
    )
    .run(
      input.mailbox.headSequence + 1n,
      input.recordedAt,
      input.mailbox.id,
      input.mailbox.revision,
    ).changes;
  if (changed === 1 || changed === 1n) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session mailbox changed before publication.",
    true,
  );
};

const requireQuota = (mailbox: MailboxRow, bytes: number): void => {
  if (
    mailbox.deliveryCount < BigInt(MAX_SESSION_MAILBOX_DELIVERIES) &&
    mailbox.contentBytes + BigInt(bytes) <=
      BigInt(MAX_SESSION_MAILBOX_CONTENT_BYTES)
  )
    return;
  throw makeNodeRuntimeError(
    "mailbox_saturated",
    "The Session mailbox durable quota is saturated.",
    true,
  );
};

const sendResult = (
  database: DatabaseSync,
  commandId: string,
  result: PersistedCommandResult,
): SessionMessageSendResult => {
  const command = commandPointer(result);
  const delivery = readDelivery(database, command.deliveryId);
  return sessionMessageSendResultSchema.parse({
    delivery: result.duplicate ? "duplicate" : "new",
    deliveryId: delivery.id,
    mailboxId: delivery.mailboxId,
    message: delivery.message,
    method: "session.message.send",
    receipt: commandReceiptFromPersisted(commandId, result),
    sequence: delivery.sequence,
  });
};

type SendSessionMessageInput = {
  readonly actorId: string;
  readonly parameters: SessionMessageSendParameters;
  readonly requestDigest: string;
  readonly senderSessionId: string;
  readonly workspaceId: string;
};
const validateSend = (
  input: SendSessionMessageInput,
): SessionMessageSendParameters => {
  const parameters = sessionMessageSendParametersSchema.parse(input.parameters);
  requireMailboxActor(input.actorId, input.senderSessionId);
  requireDigest(
    input.requestDigest,
    sessionMessageRequestDigest({ ...input, parameters }),
  );
  if (parameters.recipientSessionId !== input.senderSessionId)
    return parameters;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "A Session cannot send to itself.",
    true,
  );
};

type RecipientRow = {
  readonly sameProject?: number;
  readonly state?: string;
  readonly workspaceId?: string;
};

/** The recipient's state and Workspace, and whether its Project is the sender's. */
const readRecipient = (
  database: DatabaseSync,
  senderWorkspaceId: string,
  recipientSessionId: string,
) =>
  database
    .prepare(
      `SELECT recipient.state, recipient.workspace_id AS workspaceId,
         theirs.project_id = ours.project_id AS sameProject
       FROM sessions recipient
       JOIN workspaces theirs ON theirs.workspace_id = recipient.workspace_id
       JOIN workspaces ours ON ours.workspace_id = ?
       WHERE recipient.session_id = ?`,
    )
    .get(senderWorkspaceId, recipientSessionId) as RecipientRow | undefined;

/**
 * The Workspace of a recipient the sender may reach: any Session of the
 * sender's Project, named by its exact ID, that can receive now.
 */
const recipientWorkspaceId = (
  database: DatabaseSync,
  senderWorkspaceId: string,
  recipientSessionId: string,
): string => {
  const row = readRecipient(database, senderWorkspaceId, recipientSessionId);
  if (row?.workspaceId === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The recipient Session was not found.",
    );
  if (row.sameProject !== 1)
    throw makeNodeRuntimeError(
      SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE,
      "The recipient Session belongs to another Project; a Session messages the Sessions of its own Project.",
    );
  if (!receivableStates.has(row.state ?? ""))
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The recipient Session cannot receive a message in its current state.",
      true,
    );
  return row.workspaceId;
};

const sendMailbox = (
  database: DatabaseSync,
  input: SendSessionMessageInput,
  parameters: SessionMessageSendParameters,
): MailboxRow => {
  requireSession({
    database,
    sessionId: input.senderSessionId,
    workspaceId: input.workspaceId,
  });
  const { recipientSessionId } = parameters;
  return readMailbox(
    database,
    recipientSessionId,
    recipientWorkspaceId(database, input.workspaceId, recipientSessionId),
  );
};

type SendMutationInput = {
  readonly command: SendSessionMessageInput;
  readonly database: DatabaseSync;
  readonly mailbox: MailboxRow;
  readonly parameters: SessionMessageSendParameters;
  readonly recordedAt: string;
};
const applySendMutation = (
  input: SendMutationInput & InsertMessageInput,
): void => {
  requireMessageAdmission(
    input.database,
    input.command.senderSessionId,
    input.recordedAt,
  );
  insertMessage(input);
  advanceMailbox(input);
};
const commitSend = (input: SendMutationInput): PersistedCommandResult => {
  const bytes =
    Buffer.byteLength(input.parameters.subject, "utf8") +
    Buffer.byteLength(input.parameters.body, "utf8");
  requireQuota(input.mailbox, bytes);
  const message = { deliveryId: id("delivery"), messageId: id("message") };
  const insertion = {
    ...input,
    ...message,
    bytes,
    senderSessionId: input.command.senderSessionId,
    workspaceId: input.command.workspaceId,
  };
  return commitCommandWithMutation({
    database: input.database,
    input: sendCommand({
      command: { ...input.command, parameters: input.parameters },
      deliveryId: message.deliveryId,
      mailbox: input.mailbox,
    }),
    mutate: () => {
      applySendMutation(insertion);
    },
    recordedAt: input.recordedAt,
  });
};

export const sendSessionMessage = (
  database: DatabaseSync,
  input: SendSessionMessageInput,
  recordedAt: string,
): SessionMessageSendResult => {
  const parameters = validateSend(input);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.message.send",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined)
    return sendResult(database, parameters.commandId, existing);
  const result = commitSend({
    command: input,
    database,
    mailbox: sendMailbox(database, input, parameters),
    parameters,
    recordedAt,
  });
  return sendResult(database, parameters.commandId, result);
};

const markChecked = (
  database: DatabaseSync,
  row: DeliveryRow,
  recordedAt: string,
): DeliveryRow => {
  database
    .prepare(
      `UPDATE session_deliveries
       SET attempt_count = CASE
         WHEN attempt_count < 65535 THEN attempt_count + 1 ELSE 65535 END,
         first_checked_at = COALESCE(first_checked_at, ?), last_checked_at = ?
       WHERE delivery_id = ? AND state = 'pending'`,
    )
    .run(recordedAt, recordedAt, row.id);
  return {
    ...row,
    attemptCount:
      row.attemptCount < MAX_DELIVERY_ATTEMPTS
        ? row.attemptCount + 1n
        : MAX_DELIVERY_ATTEMPTS,
    firstCheckedAt: row.firstCheckedAt ?? recordedAt,
    lastCheckedAt: recordedAt,
  };
};

type DeliveryPage = {
  readonly full: boolean;
  readonly rows: readonly DeliveryRow[];
};
const RESULT_ENVELOPE_RESERVE_BYTES = 1024;
const boundedDeliveries = (
  rows: readonly DeliveryRow[],
): readonly DeliveryRow[] =>
  rows.reduce<DeliveryPage>(
    (page, row) => {
      if (page.full) return page;
      const candidate = [...page.rows, row];
      const bytes = Buffer.byteLength(
        JSON.stringify(candidate.map(deliveryFromRow)),
        "utf8",
      );
      return bytes <=
        MAX_SESSION_INBOX_CHECK_RESULT_BYTES - RESULT_ENVELOPE_RESERVE_BYTES
        ? { full: false, rows: candidate }
        : { full: true, rows: page.rows };
    },
    { full: false, rows: [] },
  ).rows;

const readPendingDeliveries = (
  database: DatabaseSync,
  mailboxId: string,
  limit: number,
): readonly DeliveryRow[] =>
  statementWithBigInts(
    database,
    `${deliverySelect}
     WHERE d.mailbox_id = ? AND d.state = 'pending'
     ORDER BY d.mailbox_sequence LIMIT ?`,
  )
    .all(mailboxId, limit)
    .map((row) => decodeDeliveryRow(row));

const checkResult = (
  deliveries: readonly SessionDelivery[],
  mailbox: MailboxRow,
): SessionInboxCheckResult => {
  const result = sessionInboxCheckResultSchema.parse({
    content: "untrusted_peer",
    deliveries,
    mailbox: mailboxFromRow(mailbox),
    method: "session.inbox.check",
  });
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") <=
    MAX_SESSION_INBOX_CHECK_RESULT_BYTES
  )
    return result;
  throw makeNodeRuntimeError(
    "frame_too_large",
    "The Session inbox result exceeds the encoded bound.",
  );
};

type CheckSessionInboxInput = {
  readonly parameters: SessionInboxCheckParameters;
  readonly sessionId: string;
  readonly workspaceId: string;
};
const checkSessionInboxBody = (
  database: DatabaseSync,
  input: CheckSessionInboxInput,
  recordedAt: string,
): SessionInboxCheckResult => {
  const parameters = sessionInboxCheckParametersSchema.parse(input.parameters);
  requireSession({
    database,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
  });
  const mailbox = readMailbox(database, input.sessionId, input.workspaceId);
  const rows = readPendingDeliveries(
    database,
    mailbox.id,
    parameters.limit ?? DEFAULT_SESSION_INBOX_CHECK_LIMIT,
  );
  const deliveries = boundedDeliveries(rows)
    .map((row) => markChecked(database, row, recordedAt))
    .map(deliveryFromRow);
  return checkResult(deliveries, mailbox);
};

export const checkSessionInbox = (
  database: DatabaseSync,
  input: CheckSessionInboxInput,
  recordedAt: string,
): SessionInboxCheckResult => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = checkSessionInboxBody(database, input, recordedAt);
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

type AckCommandInput = {
  readonly actorId: string;
  readonly deliveryId: string;
  readonly mailbox: MailboxRow;
  readonly parameters: SessionInboxAckParameters;
  readonly requestDigest: string;
  readonly sessionId: string;
};
const ackCommand = (input: AckCommandInput): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.mailbox.id,
  aggregateType: MAILBOX_AGGREGATE_TYPE,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    deliveryId: input.deliveryId,
    sessionId: input.sessionId,
  }),
  eventType: "session.inbox.acknowledged",
  expectedRevision: input.mailbox.revision,
  method: "session.inbox.ack",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    deliveryId: input.deliveryId,
    mailboxId: input.mailbox.id,
  }),
  targetId: input.mailbox.id,
  targetType: MAILBOX_AGGREGATE_TYPE,
});

type AcknowledgeMutationInput = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly deliveryId: string;
  readonly mailbox: MailboxRow;
  readonly recordedAt: string;
  readonly sessionId: string;
};
const markAcknowledged = (input: AcknowledgeMutationInput): void => {
  const changed = input.database
    .prepare(
      `UPDATE session_deliveries
       SET state = 'acknowledged', acknowledging_session_id = ?,
         acknowledging_actor_id = ?, acknowledged_at = ?
       WHERE delivery_id = ? AND mailbox_id = ? AND state = 'pending'`,
    )
    .run(
      input.sessionId,
      input.actorId,
      input.recordedAt,
      input.deliveryId,
      input.mailbox.id,
    ).changes;
  if (changed !== 1 && changed !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session delivery changed before acknowledgement.",
      true,
    );
};
const advanceAcknowledgedMailbox = (input: AcknowledgeMutationInput): void => {
  const changed = input.database
    .prepare(
      `UPDATE session_mailboxes
       SET delivery_count = ${PENDING_DELIVERIES}, content_bytes = ${PENDING_BYTES},
         revision = revision + 1, updated_at = ?
       WHERE mailbox_id = ? AND revision = ?`,
    )
    .run(input.recordedAt, input.mailbox.id, input.mailbox.revision).changes;
  if (changed === 1 || changed === 1n) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session mailbox changed before acknowledgement.",
    true,
  );
};
const acknowledgeDelivery = (input: AcknowledgeMutationInput): void => {
  markAcknowledged(input);
  advanceAcknowledgedMailbox(input);
};

const ackResult = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly result: PersistedCommandResult;
  },
): SessionInboxAckResult => {
  const pointer = commandPointer(input.result);
  return sessionInboxAckResultSchema.parse({
    delivery: input.result.duplicate ? "duplicate" : "new",
    deliveryRecord: readDelivery(database, pointer.deliveryId),
    mailboxId: pointer.mailboxId,
    mailboxRevision: input.result.aggregateRevision,
    method: "session.inbox.ack",
    receipt: commandReceiptFromPersisted(input.commandId, input.result),
  });
};

type AcknowledgeSessionDeliveryInput = {
  readonly actorId: string;
  readonly parameters: SessionInboxAckParameters;
  readonly requestDigest: string;
  readonly sessionId: string;
  readonly workspaceId: string;
};
const validateAck = (
  input: AcknowledgeSessionDeliveryInput,
): SessionInboxAckParameters => {
  const parameters = sessionInboxAckParametersSchema.parse(input.parameters);
  requireMailboxActor(input.actorId, input.sessionId);
  requireDigest(
    input.requestDigest,
    sessionInboxAckRequestDigest({ ...input, parameters }),
  );
  return parameters;
};

const requirePendingDelivery = (
  database: DatabaseSync,
  deliveryId: string,
  mailbox: MailboxRow,
): void => {
  const candidate = database
    .prepare(
      `SELECT delivery_id FROM session_deliveries
       WHERE delivery_id = ? AND mailbox_id = ? AND state = 'pending'`,
    )
    .get(deliveryId, mailbox.id);
  if (candidate !== undefined) return;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The pending Session delivery was not found.",
  );
};

type CommitAckInput = {
  readonly command: AcknowledgeSessionDeliveryInput;
  readonly database: DatabaseSync;
  readonly mailbox: MailboxRow;
  readonly parameters: SessionInboxAckParameters;
  readonly recordedAt: string;
};
const requireAckRevision = (input: CommitAckInput): void => {
  if (
    input.mailbox.revision.toString() ===
    input.parameters.expectedMailboxRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session mailbox revision changed before acknowledgement.",
    true,
  );
};
const ackMutation = (input: CommitAckInput): AcknowledgeMutationInput => ({
  actorId: input.command.actorId,
  database: input.database,
  deliveryId: input.parameters.deliveryId,
  mailbox: input.mailbox,
  recordedAt: input.recordedAt,
  sessionId: input.command.sessionId,
});
const commitAck = (input: CommitAckInput): PersistedCommandResult => {
  requireAckRevision(input);
  requirePendingDelivery(
    input.database,
    input.parameters.deliveryId,
    input.mailbox,
  );
  return commitCommandWithMutation({
    database: input.database,
    input: ackCommand({
      ...input.command,
      deliveryId: input.parameters.deliveryId,
      mailbox: input.mailbox,
      parameters: input.parameters,
    }),
    mutate: () => {
      acknowledgeDelivery(ackMutation(input));
    },
    recordedAt: input.recordedAt,
  });
};

export const acknowledgeSessionDelivery = (
  database: DatabaseSync,
  input: AcknowledgeSessionDeliveryInput,
  recordedAt: string,
): SessionInboxAckResult => {
  const parameters = validateAck(input);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.inbox.ack",
    requestDigest: input.requestDigest,
  });
  const result =
    existing ??
    commitAck({
      command: input,
      database,
      mailbox: readMailbox(database, input.sessionId, input.workspaceId),
      parameters,
      recordedAt,
    });
  return ackResult(database, {
    commandId: parameters.commandId,
    result,
  });
};
