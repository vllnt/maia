import type { DatabaseSync } from "node:sqlite";

import {
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  type TurnCancelParameters,
  type TurnCancelResult,
  turnCancelResultSchema,
  type TurnQueueListResult,
  turnQueueListResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../storage/transaction/index.js";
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

type CancelOutcome = TurnCancelResult["outcome"];

/**
 * What a cancel finds once it holds the write lock. It ends a queued turn at
 * the revision asked. A turn that left the queue first is already dispatched,
 * and one that ended failed has nothing left to cancel. The cancel
 * compares the turn's own revision, not the Session's, so another send or an
 * unrelated turn event never makes a cancel of this turn stale.
 */
const cancelOutcome = (
  row: TurnRow,
  expectedRevision: string,
): CancelOutcome => {
  if (row.state === "failed")
    throw makeNodeRuntimeError(
      "turn_not_queued",
      "The turn already ended as failed.",
    );
  if (row.state !== "queued") return "already_dispatched";
  if (row.revision.toString() !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The turn changed before the cancel was accepted: it is now at revision ${row.revision.toString()}; retry at it with the same command id.`,
      true,
    );
  return "cancelled";
};

/** A receipt from before the outcome existed holds none, and records a cancel that won. */
const storedCancel = Schema.fromJsonString(
  Schema.Struct({
    outcome: Schema.optional(
      Schema.Literals(["cancelled", "already_dispatched"]),
    ),
  }),
);

const cancelResult = (
  database: DatabaseSync,
  commandId: string,
  persisted: PersistedCommandResult,
): TurnCancelResult =>
  turnCancelResultSchema.parse({
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: "turn.cancel",
    outcome:
      Schema.decodeUnknownSync(storedCancel)(persisted.resultJson).outcome ??
      "cancelled",
    receipt: commandReceiptFromPersisted(commandId, persisted),
    turn: readTurn(database, persisted.targetId),
  });

const cancelCommand = (
  database: DatabaseSync,
  input: CancelTurnInput,
  decision: { readonly outcome: CancelOutcome; readonly row: TurnRow },
): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.actorId,
  aggregateId: input.parameters.commandId,
  aggregateType: "turn-cancel",
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(readSession(database, decision.row.sessionId)),
    turnId: decision.row.id,
  }),
  eventType:
    decision.outcome === "cancelled" ? "turn.cancelled" : "turn.cancel.lost",
  method: "turn.cancel",
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    outcome: decision.outcome,
    turnId: decision.row.id,
  }),
  targetId: decision.row.id,
  targetType: "turn",
});

/**
 * Decides and records one cancel inside the open write transaction. The read
 * that finds the turn queued and the write that ends it share the lock, so a
 * dispatch cannot land between them. The same command id replays its receipt
 * before anything changes.
 */
const settleCancel = (
  database: DatabaseSync,
  input: CancelTurnInput,
  recordedAt: string,
): PersistedCommandResult => {
  const { actorId, parameters, requestDigest } = input;
  const existing = findPersistedCommand(database, {
    actorId,
    commandId: parameters.commandId,
    method: "turn.cancel",
    requestDigest,
  });
  if (existing !== undefined) return existing;
  const row = readTurnRow(database, parameters.turnId);
  const outcome = cancelOutcome(row, parameters.expectedRevision);
  if (outcome === "cancelled")
    // A cancelled turn ends the way a queued turn always ended: rejected.
    failTurnInOpenTransaction(database, {
      reason: "turn_rejected",
      recordedAt,
      row,
      state: "failed",
    });
  return commitCommandInCurrentTransaction(
    database,
    cancelCommand(database, input, { outcome, row }),
    recordedAt,
  );
};

/**
 * Cancels one queued turn, or reports that a dispatch got there first. The
 * dispatcher moves a turn out of `queued` with a compare-and-set on its state
 * and revision under the same write lock, so one of the two wins. A cancelled
 * turn never starts, and a turn that started is never cancelled: the outcome is
 * `already_dispatched`, the receipt stays on record and nothing changes. A
 * turn that ended failed gets the refusal `turn_not_queued`.
 */
export const cancelQueuedTurn = (
  database: DatabaseSync,
  input: CancelTurnInput,
  recordedAt: string,
): TurnCancelResult =>
  cancelResult(
    database,
    input.parameters.commandId,
    inImmediateTransaction(database, () =>
      settleCancel(database, input, recordedAt),
    ),
  );
