import { Buffer } from "node:buffer";

import {
  COMMAND_RECEIPT_SCHEMA_VERSION,
  type CommandReceipt,
  commandReceiptSchema,
  MAX_RECEIPT_LIST_RESULT_BYTES,
  type ReceiptGetResult,
  receiptGetResultSchema,
  type ReceiptListItem,
  receiptListItemSchema,
  type ReceiptListResult,
  receiptListResultSchema,
} from "@maiaos/protocol";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { projectPersistedSession } from "../../session/storage/projection/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

export type PersistedReceiptListRow = {
  readonly actorId: string;
  readonly commandId: string;
  readonly createdAt: string;
  readonly method: string;
  readonly receiptId: string;
  readonly targetId: string;
  readonly targetType: string;
};

/** A receipt the caller may not read answers like an unknown command ID. */
export const receiptNotFound = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The command receipt was not found.",
  );

export const commandReceiptFromPersisted = (
  commandId: string,
  result: PersistedCommandResult,
): CommandReceipt =>
  commandReceiptSchema.parse({
    actorId: result.actorId,
    aggregateRevision: result.aggregateRevision,
    commandId,
    createdAt: result.createdAt,
    eventCursor: result.eventCursor,
    method: result.method,
    ...(result.proposedBy === undefined
      ? {}
      : { proposedBy: result.proposedBy }),
    receiptId: result.receiptId,
    schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
    state: "succeeded",
    target: { id: result.targetId, type: result.targetType },
    updatedAt: result.createdAt,
  });

const projectPersistedCommandResult = (
  result: PersistedCommandResult,
): unknown => {
  const decoded: unknown = JSON.parse(result.resultJson);
  return result.method === "session.create" || result.method === "session.start"
    ? projectPersistedSession(decoded)
    : decoded;
};

/**
 * `oldestEventCursor` is the journal's oldest retained global sequence. A
 * receipt cursor of 0 means no event (live-terminal receipts), never pruned.
 */
export const receiptResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
  oldestEventCursor: string,
): ReceiptGetResult =>
  receiptGetResultSchema.parse({
    ...(BigInt(result.eventCursor) > 0n &&
    BigInt(result.eventCursor) < BigInt(oldestEventCursor)
      ? { eventsPruned: true }
      : {}),
    method: "receipt.get",
    receipt: commandReceiptFromPersisted(commandId, result),
    result: projectPersistedCommandResult(result),
  });

export const receiptListItemFromPersisted = (
  row: PersistedReceiptListRow,
): ReceiptListItem => {
  try {
    return receiptListItemSchema.parse({
      commandId: row.commandId,
      createdAt: row.createdAt,
      method: row.method,
      receiptId: row.receiptId,
      state: "succeeded",
      target: { id: row.targetId, type: row.targetType },
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted command receipt list row is invalid.",
    );
  }
};

export const receiptListResultFromPersisted = (
  rows: readonly PersistedReceiptListRow[],
  nextCursor: string | undefined,
): ReceiptListResult => {
  const result = receiptListResultSchema.parse({
    items: rows.map(receiptListItemFromPersisted),
    method: "receipt.list",
    ...(nextCursor === undefined ? {} : { nextCursor }),
  });
  if (
    Buffer.byteLength(JSON.stringify(result), "utf8") >
    MAX_RECEIPT_LIST_RESULT_BYTES
  ) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The command receipt list result exceeds the encoded bound.",
    );
  }
  return result;
};
