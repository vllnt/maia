import type { DatabaseSync } from "node:sqlite";

import {
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  type TurnCancelParameters,
  type TurnCancelResult,
  turnCancelResultSchema,
  type TurnQueueListResult,
  turnQueueListResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import {
  readSession,
  sessionRuntimeProfile,
} from "../../storage/record/index.js";

import { failTurnInOpenTransaction } from "./interrupt.js";
import {
  decodeTurnRow,
  readTurn,
  readTurnRow,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "./record.js";

const utf8 = new TextEncoder();

/** The input cut to the preview bound at a character boundary. */
const inputPreview = (text: string): string => {
  const bytes = utf8.encode(text);
  if (bytes.byteLength <= MAX_TURN_QUEUE_PREVIEW_BYTES) return text;
  return new TextDecoder()
    .decode(bytes.subarray(0, MAX_TURN_QUEUE_PREVIEW_BYTES))
    .replace(/�+$/u, "");
};

const queueEntry = (row: TurnRow, index: number) => ({
  createdAt: row.createdAt,
  id: row.id,
  inputPreview: inputPreview(row.inputText),
  position: index + 1,
  revision: row.revision.toString(),
});

const activeEntry = (row: TurnRow | undefined) =>
  row === undefined
    ? {}
    : {
        activeTurn: {
          id: row.id,
          revision: row.revision.toString(),
          state: row.state,
        },
      };

/** The dispatching or running turn and the queued turns behind it, in send order. */
export const readTurnQueue = (
  database: DatabaseSync,
  sessionId: string,
): TurnQueueListResult => {
  readSession(database, sessionId);
  const rows = statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ?
     AND state IN ('queued', 'dispatching', 'running') ORDER BY sequence`,
  )
    .all(sessionId)
    .map(decodeTurnRow);
  return turnQueueListResultSchema.parse({
    ...activeEntry(rows.find((row) => row.state !== "queued")),
    method: "turn.queue.list",
    queue: rows.filter((row) => row.state === "queued").map(queueEntry),
    sessionId,
  });
};

type CancelTurnInput = {
  readonly actorId: string;
  readonly parameters: TurnCancelParameters;
  readonly requestDigest: string;
};

/**
 * A cancel compares the turn's own revision, not the Session's: another send
 * or an unrelated turn event never makes a cancel of this turn stale.
 */
const requireCancellable = (row: TurnRow, expectedRevision: string): void => {
  if (row.state !== "queued") {
    throw makeNodeRuntimeError(
      "turn_not_queued",
      row.state === "dispatching" || row.state === "running"
        ? `The turn is already ${row.state} and can no longer be cancelled: interrupt it instead.`
        : `The turn already ended as ${row.state}.`,
    );
  }
  if (row.revision.toString() !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The turn changed before the cancel was accepted: it is now at revision ${row.revision.toString()}; retry at it with the same command id.`,
      true,
    );
  }
};

const cancelResult = (
  database: DatabaseSync,
  commandId: string,
  persisted: PersistedCommandResult,
): TurnCancelResult =>
  turnCancelResultSchema.parse({
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: "turn.cancel",
    receipt: commandReceiptFromPersisted(commandId, persisted),
    turn: readTurn(database, persisted.targetId),
  });

const cancelCommand = (
  database: DatabaseSync,
  input: CancelTurnInput,
  row: TurnRow,
): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.parameters.commandId,
  aggregateType: "turn-cancel",
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(readSession(database, row.sessionId)),
    turnId: row.id,
  }),
  eventType: "turn.cancelled",
  expectedRevision: 0n,
  method: "turn.cancel",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ turnId: row.id }),
  targetId: row.id,
  targetType: "turn",
});

/** Ends the queued turn as an interrupt of a queued turn always did. */
const withdrawQueuedTurn =
  (
    database: DatabaseSync,
    parameters: TurnCancelParameters,
    recordedAt: string,
  ) =>
  (): void => {
    const row = readTurnRow(database, parameters.turnId);
    requireCancellable(row, parameters.expectedRevision);
    failTurnInOpenTransaction(database, {
      reason: "turn_rejected",
      recordedAt,
      row,
      state: "failed",
    });
  };

/**
 * Withdraws one queued turn before it dispatches. The turn ends failed with
 * `turn_rejected`, as an interrupt of a queued turn does. A turn that began
 * dispatching belongs to the executor: cancelling it fails `turn_not_queued`.
 */
export const cancelQueuedTurn = (
  database: DatabaseSync,
  input: CancelTurnInput,
  recordedAt: string,
): TurnCancelResult => {
  const { actorId, parameters, requestDigest } = input;
  const { commandId, expectedRevision, turnId } = parameters;
  const existing = findPersistedCommand(database, {
    actorId,
    commandId,
    method: "turn.cancel",
    requestDigest,
  });
  if (existing !== undefined)
    return cancelResult(database, commandId, existing);
  const row = readTurnRow(database, turnId);
  requireCancellable(row, expectedRevision);
  return cancelResult(
    database,
    commandId,
    commitCommandWithMutation({
      database,
      input: cancelCommand(database, input, row),
      mutate: withdrawQueuedTurn(database, parameters, recordedAt),
      recordedAt,
    }),
  );
};
