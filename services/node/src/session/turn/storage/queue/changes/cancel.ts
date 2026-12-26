import {
  type TurnCancelParameters,
  type TurnCancelResult,
  turnCancelResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../../../storage/transaction/index.js";
import { failTurnInOpenTransaction } from "../../lifecycle/index.js";
import { readTurn } from "../../record/index.js";

import {
  findQueueChange,
  queueChangeCommand,
  readQueueStanding,
} from "./change.js";
import type { QueueDatabase } from "./database.js";

type CancelTurnInput = {
  readonly actorId: string;
  readonly parameters: TurnCancelParameters;
  readonly requestDigest: string;
};

type CancelOutcome = TurnCancelResult["outcome"];

/** A receipt from before the outcome existed holds none, and records a cancel that won. */
const storedCancel = Schema.fromJsonString(
  Schema.Struct({
    outcome: Schema.optional(
      Schema.Literals(["cancelled", "already_dispatched"]),
    ),
  }),
);

const cancelResult = (
  database: QueueDatabase,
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

/**
 * Decides and records one cancel inside the open write transaction. The read
 * that finds the turn queued and the write that ends it share the lock, so a
 * dispatch cannot land between them. The same command id replays its receipt
 * before anything changes.
 */
const settleCancel = (
  database: QueueDatabase,
  input: CancelTurnInput,
  recordedAt: string,
): PersistedCommandResult => {
  const existing = findQueueChange(database, input, "turn.cancel");
  if (existing !== undefined) return existing;
  const { parameters } = input;
  const { queued, row } = readQueueStanding(database, parameters, "cancel");
  if (queued)
    // A cancelled turn ends the way a queued turn always ended: rejected.
    failTurnInOpenTransaction(database, {
      reason: "turn_rejected",
      recordedAt,
      row,
      state: "failed",
    });
  const outcome: CancelOutcome = queued ? "cancelled" : "already_dispatched";
  return commitCommandInCurrentTransaction(
    database,
    queueChangeCommand(database, input, {
      aggregateType: "turn-cancel",
      eventType: queued ? "turn.cancelled" : "turn.cancel.lost",
      method: "turn.cancel",
      result: { outcome },
      row,
    }),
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
  database: QueueDatabase,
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
