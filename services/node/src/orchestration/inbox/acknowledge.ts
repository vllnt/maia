import {
  type OrchestrationDelivery,
  type OrchestrationInboxAckParameters,
  type OrchestrationInboxAckResult,
  orchestrationInboxAckResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandWithMutation,
  commitIdempotentCommandReceipt,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  commandBase,
  LOCAL_USER_ACTOR_ID,
  mailboxFromRow,
  type MailboxRow,
  ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
  type OrchestrationDatabase,
  readCommandPointer,
  readMailboxById,
  readMailboxForOwner,
  readOrchestrationDelivery,
  requireCoordinator,
  requireLocalCoordinatorActor,
  requireOneChange,
} from "../storage/index.js";

const inboxAckResultFromCommand = (
  database: OrchestrationDatabase,
  commandId: string,
  result: PersistedCommandResult,
): OrchestrationInboxAckResult => {
  const pointer = readCommandPointer(result);
  if (pointer.deliveryId === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The inbox acknowledgement Delivery pointer is missing.",
    );
  }
  const delivery = readOrchestrationDelivery(database, pointer.deliveryId);
  return orchestrationInboxAckResultSchema.parse({
    delivery,
    mailbox: mailboxFromRow(readMailboxById(database, delivery.mailboxId)),
    method: "run.inbox.ack",
    receipt: commandReceiptFromPersisted(commandId, result),
  });
};

type InboxAckInput = {
  readonly actorId: string;
  readonly parameters: OrchestrationInboxAckParameters;
  readonly requestDigest: string;
};

const makeInboxAckCommand = (
  input: InboxAckInput,
  mailbox: MailboxRow,
  sourceCommandId?: string,
): PersistedCommand =>
  commandBase({
    actorId: input.actorId,
    aggregateId: mailbox.id,
    aggregateType: ORCHESTRATION_MAILBOX_AGGREGATE_TYPE,
    commandId: input.parameters.commandId,
    eventPayload:
      sourceCommandId === undefined
        ? {
            deliveryId: input.parameters.deliveryId,
            owner: input.parameters.owner,
            runId: input.parameters.runId,
          }
        : { deliveryId: input.parameters.deliveryId, sourceCommandId },
    eventType:
      sourceCommandId === undefined
        ? "delivery.acknowledged"
        : "delivery.acknowledgement-receipt",
    expectedRevision: BigInt(input.parameters.expectedMailboxRevision),
    method: "run.inbox.ack",
    pointer: {
      deliveryId: input.parameters.deliveryId,
      runId: input.parameters.runId,
    },
    requestDigest: input.requestDigest,
  });

const readAckSourceCommandId = (
  database: OrchestrationDatabase,
  deliveryId: string,
): string => {
  const row = database
    .prepare(
      `SELECT acknowledgement_command_id AS commandId
       FROM orchestration_deliveries WHERE delivery_id = ?`,
    )
    .get(deliveryId);
  return Schema.decodeUnknownSync(Schema.Struct({ commandId: Schema.String }))(
    row,
  ).commandId;
};

const requireAckMailbox = (
  database: OrchestrationDatabase,
  input: InboxAckInput,
  mailboxId: string,
): MailboxRow => {
  requireCoordinator(
    database,
    input.parameters.runId,
    input.parameters.coordinatorEpoch,
  );
  const mailbox = readMailboxForOwner(
    database,
    input.parameters.runId,
    input.parameters.owner,
  );
  if (
    mailbox.id !== mailboxId ||
    mailbox.revision !== BigInt(input.parameters.expectedMailboxRevision)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Mailbox revision changed before acknowledgement.",
      true,
    );
  }
  return mailbox;
};

const requireAckDelivery = (
  database: OrchestrationDatabase,
  input: InboxAckInput,
  mailbox: MailboxRow,
): OrchestrationDelivery => {
  const delivery = readOrchestrationDelivery(
    database,
    input.parameters.deliveryId,
  );
  if (delivery.mailboxId !== mailbox.id) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Delivery does not belong to the selected Mailbox.",
    );
  }
  return delivery;
};

const validateAckReplay = (
  database: OrchestrationDatabase,
  input: InboxAckInput,
  mailboxId: string,
): void => {
  const mailbox = requireAckMailbox(database, input, mailboxId);
  const delivery = requireAckDelivery(database, input, mailbox);
  if (
    delivery.state !== "acknowledged" ||
    delivery.acknowledgingActorId !== LOCAL_USER_ACTOR_ID
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The acknowledged Delivery changed before receipt persistence.",
      true,
    );
  }
};

type InboxAckCommit = {
  readonly database: OrchestrationDatabase;
  readonly input: InboxAckInput;
  readonly mailbox: MailboxRow;
  readonly recordedAt: string;
};

const replayInboxAcknowledgement = (
  commit: InboxAckCommit,
): OrchestrationInboxAckResult => {
  const sourceCommandId = readAckSourceCommandId(
    commit.database,
    commit.input.parameters.deliveryId,
  );
  const result = commitIdempotentCommandReceipt({
    database: commit.database,
    input: makeInboxAckCommand(commit.input, commit.mailbox, sourceCommandId),
    recordedAt: commit.recordedAt,
    sourceCommandId,
    sourceMethod: "run.inbox.ack",
    validate: () => {
      validateAckReplay(commit.database, commit.input, commit.mailbox.id);
    },
  });
  return inboxAckResultFromCommand(
    commit.database,
    commit.input.parameters.commandId,
    result,
  );
};

type AckMutation = {
  readonly database: OrchestrationDatabase;
  readonly input: InboxAckInput;
  readonly mailboxId: string;
  readonly recordedAt: string;
};

const acknowledgePendingDelivery = (
  mutation: AckMutation,
  mailbox: MailboxRow,
  delivery: OrchestrationDelivery,
): void => {
  if (delivery.state !== "pending") return;
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_deliveries SET state = 'acknowledged',
          acknowledging_actor_id = 'actor_local_user',
          acknowledgement_command_id = ?, acknowledged_at = ?
         WHERE delivery_id = ? AND mailbox_id = ? AND state = 'pending'`,
      )
      .run(
        mutation.input.parameters.commandId,
        mutation.recordedAt,
        delivery.id,
        mailbox.id,
      ),
    "The Delivery changed before acknowledgement.",
  );
};

const requireDeliveryAckActor = (delivery: OrchestrationDelivery): void => {
  if (
    delivery.state === "acknowledged" &&
    delivery.acknowledgingActorId !== LOCAL_USER_ACTOR_ID
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Delivery was acknowledged by a different actor.",
    );
  }
};

const mutateInboxAcknowledgement = (mutation: AckMutation): void => {
  const mailbox = requireAckMailbox(
    mutation.database,
    mutation.input,
    mutation.mailboxId,
  );
  const delivery = requireAckDelivery(
    mutation.database,
    mutation.input,
    mailbox,
  );
  requireDeliveryAckActor(delivery);
  const nextMailboxRevision = advanceSignedSqliteInteger(mailbox.revision);
  acknowledgePendingDelivery(mutation, mailbox, delivery);
  requireOneChange(
    mutation.database
      .prepare(
        `UPDATE orchestration_mailboxes SET revision = ?,
          updated_at = ? WHERE mailbox_id = ? AND revision = ?`,
      )
      .run(
        nextMailboxRevision,
        mutation.recordedAt,
        mailbox.id,
        mailbox.revision,
      ),
    "The Mailbox changed before acknowledgement.",
  );
};

const commitInboxAcknowledgement = (
  commit: InboxAckCommit,
): OrchestrationInboxAckResult => {
  const result = commitCommandWithMutation({
    database: commit.database,
    input: makeInboxAckCommand(commit.input, commit.mailbox),
    mutate: () => {
      mutateInboxAcknowledgement({
        database: commit.database,
        input: commit.input,
        mailboxId: commit.mailbox.id,
        recordedAt: commit.recordedAt,
      });
    },
    recordedAt: commit.recordedAt,
  });
  return inboxAckResultFromCommand(
    commit.database,
    commit.input.parameters.commandId,
    result,
  );
};

const readInboxAckMailbox = (
  database: OrchestrationDatabase,
  input: InboxAckInput,
): MailboxRow => {
  requireCoordinator(
    database,
    input.parameters.runId,
    input.parameters.coordinatorEpoch,
  );
  return readMailboxForOwner(
    database,
    input.parameters.runId,
    input.parameters.owner,
  );
};

export const acknowledgeOrchestrationDelivery = (
  database: OrchestrationDatabase,
  input: InboxAckInput,
  recordedAt: string,
): OrchestrationInboxAckResult => {
  requireLocalCoordinatorActor(input.actorId);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: "run.inbox.ack",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return inboxAckResultFromCommand(
      database,
      input.parameters.commandId,
      existing,
    );
  }
  const mailbox = readInboxAckMailbox(database, input);
  const delivery = requireAckDelivery(database, input, mailbox);
  const commit = { database, input, mailbox, recordedAt };
  return delivery.state === "acknowledged" &&
    delivery.acknowledgingActorId === LOCAL_USER_ACTOR_ID
    ? replayInboxAcknowledgement(commit)
    : commitInboxAcknowledgement(commit);
};
