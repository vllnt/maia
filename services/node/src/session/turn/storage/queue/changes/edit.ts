import { createHash } from "node:crypto";

import {
  SESSION_ROLE_DENIED_ERROR_CODE,
  type TurnQueueEditParameters,
  type TurnQueueEditResult,
  turnQueueEditResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../../../storage/transaction/index.js";
import {
  type CheckedTurnSendParameters,
  readTurn,
} from "../../record/index.js";

import {
  findQueueChange,
  queueChangeCommand,
  readQueueStanding,
  reviseQueuedTurn,
} from "./change.js";
import type { QueueDatabase } from "./database.js";

type EditTurnInput = {
  readonly actorId: string;
  /** The actor may change the turns it queued and no other: a Session's, never a person's. */
  readonly ownTurnsOnly?: boolean;
  /** The new text passed the declared-command guard, as a sent turn's did. */
  readonly parameters: Omit<TurnQueueEditParameters, "input"> & {
    readonly input: CheckedTurnSendParameters["input"];
  };
  readonly requestDigest: string;
};

/** Who sent a turn: the actor its `turn.send` receipt names. */
const queuedBy = (database: QueueDatabase, turnId: string): unknown =>
  database
    .prepare(
      `SELECT actor_id AS actorId FROM command_receipts
       WHERE method = 'turn.send' AND target_type = 'turn' AND target_id = ?`,
    )
    .get(turnId)?.actorId;

/** Refuses an actor held to its own turns an edit of a turn someone else queued. */
const requireOwnTurn = (
  database: QueueDatabase,
  input: EditTurnInput,
): void => {
  const { actorId, ownTurnsOnly, parameters } = input;
  if (
    ownTurnsOnly === true &&
    queuedBy(database, parameters.turnId) !== actorId
  )
    throw makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A Session edits the turns it queued, and no other.",
    );
};

const settleEdit = (
  database: QueueDatabase,
  input: EditTurnInput,
  recordedAt: string,
): PersistedCommandResult => {
  const existing = findQueueChange(database, input, "turn.queue.edit");
  if (existing !== undefined) return existing;
  const { parameters } = input;
  requireOwnTurn(database, input);
  const { queued, row } = readQueueStanding(database, parameters, "edit");
  if (!queued)
    throw makeNodeRuntimeError(
      "turn_not_queued",
      `The turn is ${row.state}, not queued: its text can no longer change.`,
    );
  const { text } = parameters.input;
  reviseQueuedTurn(database, { recordedAt, row, text });
  return commitCommandInCurrentTransaction(
    database,
    queueChangeCommand(database, input, {
      aggregateType: "turn-edit",
      event: { inputDigest: createHash("sha256").update(text).digest("hex") },
      eventType: "turn.edited",
      method: "turn.queue.edit",
      result: {},
      row,
    }),
    recordedAt,
  );
};

/**
 * Replaces the text of one queued turn, which keeps its place and its files.
 * The read that finds the turn queued and the write that changes it share
 * the lock, so the dispatcher never starts a turn half edited: it runs the
 * old text or the new one. A turn that left the queue gets the refusal
 * `turn_not_queued` and nothing changes. The event names the new text by its
 * digest, never as text.
 */
export const editQueuedTurn = (
  database: QueueDatabase,
  input: EditTurnInput,
  recordedAt: string,
): TurnQueueEditResult => {
  const persisted = inImmediateTransaction(database, () =>
    settleEdit(database, input, recordedAt),
  );
  return turnQueueEditResultSchema.parse({
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: "turn.queue.edit",
    receipt: commandReceiptFromPersisted(input.parameters.commandId, persisted),
    turn: readTurn(database, persisted.targetId),
  });
};
