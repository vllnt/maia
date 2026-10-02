import type { DatabaseSync } from "node:sqlite";

import { receiptListCursorSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  type PersistedReceiptListRow,
  receiptListItemFromPersisted,
} from "./codec.js";

export type ReceiptListCursorMaterial = {
  readonly commandId: string;
  readonly createdAt: string;
};

const cursorRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  createdAt: Schema.String,
  method: Schema.String,
  receiptId: Schema.String,
  targetId: Schema.String,
  targetType: Schema.String,
});
const decodeCursorRow = Schema.decodeUnknownSync(cursorRowSchema, {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const invalidCursorInput = () =>
  makeNodeRuntimeError("storage_failed", "The receipt list cursor is invalid.");

const missingCursor = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The command receipt was not found.",
  );

const corruptCursor = () =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted command receipt list cursor is invalid.",
  );

const loadCursorRow = (database: DatabaseSync, cursor: string): unknown =>
  database
    .prepare(
      `SELECT command_id AS commandId, receipt_id AS receiptId, method,
              actor_id AS actorId, created_at AS createdAt,
              target_id AS targetId, target_type AS targetType
       FROM command_receipts WHERE command_id = ?`,
    )
    .get(cursor);

const decodeCursorMaterial = (row: unknown): ReceiptListCursorMaterial => {
  let persisted: PersistedReceiptListRow;
  try {
    persisted = decodeCursorRow(row);
  } catch {
    throw corruptCursor();
  }
  try {
    const item = receiptListItemFromPersisted(persisted);
    return {
      commandId: item.commandId,
      createdAt: item.createdAt,
    };
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw corruptCursor();
  }
};

export const resolveReceiptListCursor = (
  database: DatabaseSync,
  cursor: string,
): ReceiptListCursorMaterial => {
  try {
    receiptListCursorSchema.parse(cursor);
  } catch {
    throw invalidCursorInput();
  }
  const row = loadCursorRow(database, cursor);
  if (row === undefined) {
    throw missingCursor();
  }
  return decodeCursorMaterial(row);
};
