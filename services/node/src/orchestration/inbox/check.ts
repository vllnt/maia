import { Buffer } from "node:buffer";

import {
  MAX_ORCHESTRATION_CHECK_RESULT_BYTES,
  MAX_ORCHESTRATION_DELIVERY_ATTEMPTS,
  type OrchestrationInboxCheckParameters,
  type OrchestrationInboxCheckResult,
  orchestrationInboxCheckResultSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  decodeDeliveryRow,
  deliveryFromRow,
  type DeliveryRow,
  deliverySelect,
  mailboxFromRow,
  type MailboxRow,
  type OrchestrationDatabase,
  readMailboxForOwner,
  readOrchestrationDelivery,
  requireCoordinator,
  requireOneChange,
  statementWithBigInts,
} from "../storage/index.js";

const nextDeliveryRow = (
  row: DeliveryRow,
  recordedAt: string,
): DeliveryRow => ({
  ...row,
  attemptCount:
    row.attemptCount >= BigInt(MAX_ORCHESTRATION_DELIVERY_ATTEMPTS)
      ? BigInt(MAX_ORCHESTRATION_DELIVERY_ATTEMPTS)
      : row.attemptCount + 1n,
  firstDeliveredAt: row.firstDeliveredAt ?? recordedAt,
  lastDeliveredAt: recordedAt,
});

const encodedInboxResult = (
  mailbox: MailboxRow,
  rows: readonly DeliveryRow[],
): OrchestrationInboxCheckResult =>
  orchestrationInboxCheckResultSchema.parse({
    items: rows.map(deliveryFromRow),
    mailbox: mailboxFromRow(mailbox),
    method: "run.inbox.check",
  });

const chooseInboxDeliveries = (
  mailbox: MailboxRow,
  rows: readonly DeliveryRow[],
  recordedAt: string,
): readonly DeliveryRow[] =>
  rows.reduce<{ chosen: DeliveryRow[]; full: boolean }>(
    (selection, row) => {
      if (selection.full) return selection;
      const next = nextDeliveryRow(row, recordedAt);
      const candidate = encodedInboxResult(mailbox, [
        ...selection.chosen,
        next,
      ]);
      const full =
        Buffer.byteLength(JSON.stringify(candidate), "utf8") >
        MAX_ORCHESTRATION_CHECK_RESULT_BYTES;
      return full
        ? { chosen: selection.chosen, full }
        : { chosen: [...selection.chosen, next], full };
    },
    { chosen: [], full: false },
  ).chosen;

const recordDeliveryChecks = (
  database: OrchestrationDatabase,
  rows: readonly DeliveryRow[],
  recordedAt: string,
): void => {
  rows.forEach((row) => {
    requireOneChange(
      database
        .prepare(
          `UPDATE orchestration_deliveries
           SET attempt_count = ?, first_delivered_at = COALESCE(first_delivered_at, ?),
             last_delivered_at = ?
           WHERE delivery_id = ? AND state = 'pending'`,
        )
        .run(row.attemptCount, recordedAt, recordedAt, row.id),
      "The Delivery changed during inbox check.",
    );
  });
};

const requireEncodedInboxBound = (
  result: OrchestrationInboxCheckResult,
): void => {
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_ORCHESTRATION_CHECK_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The bounded inbox check result exceeded its encoded ceiling.",
    );
  }
};

const readPendingDeliveryRows = (
  database: OrchestrationDatabase,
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

const checkOrchestrationInboxTransaction = (
  database: OrchestrationDatabase,
  parameters: OrchestrationInboxCheckParameters,
  recordedAt: string,
): OrchestrationInboxCheckResult => {
  requireCoordinator(database, parameters.runId, parameters.coordinatorEpoch);
  const mailbox = readMailboxForOwner(
    database,
    parameters.runId,
    parameters.owner,
  );
  const rows = readPendingDeliveryRows(database, mailbox.id, parameters.limit);
  const chosen = chooseInboxDeliveries(mailbox, rows, recordedAt);
  recordDeliveryChecks(database, chosen, recordedAt);
  const persisted = chosen.map((row) =>
    readOrchestrationDelivery(database, row.id),
  );
  const result = orchestrationInboxCheckResultSchema.parse({
    items: persisted,
    mailbox: mailboxFromRow(mailbox),
    method: "run.inbox.check",
  });
  requireEncodedInboxBound(result);
  return result;
};

export const checkOrchestrationInbox = (
  database: OrchestrationDatabase,
  parameters: OrchestrationInboxCheckParameters,
  recordedAt: string,
): OrchestrationInboxCheckResult =>
  inImmediateTransaction(database, () =>
    checkOrchestrationInboxTransaction(database, parameters, recordedAt),
  );
