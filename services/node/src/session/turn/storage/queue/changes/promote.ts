import {
  type TurnQueuePromoteParameters,
  type TurnQueuePromoteResult,
  turnQueuePromoteResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../../../storage/transaction/index.js";
import { readSession } from "../../../../storage/record/index.js";
import {
  completeSteeredTurnInOpenTransaction,
  moveTurnToQueueFront,
  readRunningTurnId,
} from "../../lifecycle/index.js";
import { readTurn, type TurnRow } from "../../record/index.js";

import {
  findQueueChange,
  queueChangeCommand,
  readQueueStanding,
  reviseQueuedTurn,
} from "./change.js";
import type { QueueDatabase } from "./database.js";

type PromoteTurnInput = {
  readonly actorId: string;
  /** Interrupt the turn found running. */
  readonly interruptRunning?: boolean;
  readonly parameters: TurnQueuePromoteParameters;
  readonly requestDigest: string;
  /** The running turn that takes the promoted turn's text, which then leaves the queue. */
  readonly steerInto?: string;
};

/**
 * A recorded promote. `interruptAt` is the Session revision the Node's
 * interrupt of `result.sourceTurnId` takes, kept so a retry names the same
 * interrupt.
 */
export type PromotedTurn = {
  readonly interruptAt?: string;
  readonly result: TurnQueuePromoteResult;
};

const storedPromote = Schema.fromJsonString(
  Schema.Struct({
    interruptAt: Schema.optional(Schema.String),
    outcome: Schema.Literals(["promoted", "already_dispatched"]),
    path: Schema.optional(Schema.Literals(["interrupt-restart", "native"])),
    sourceTurnId: Schema.optional(Schema.String),
  }),
);

const promotedTurn = (
  database: QueueDatabase,
  commandId: string,
  persisted: PersistedCommandResult,
): PromotedTurn => {
  const { interruptAt, ...stored } = Schema.decodeUnknownSync(storedPromote)(
    persisted.resultJson,
  );
  return {
    ...(interruptAt === undefined ? {} : { interruptAt }),
    result: turnQueuePromoteResultSchema.parse({
      ...stored,
      delivery: persisted.duplicate ? "duplicate" : "new",
      method: "turn.queue.promote",
      receipt: commandReceiptFromPersisted(commandId, persisted),
      turn: readTurn(database, persisted.targetId),
    }),
  };
};

/**
 * Places a promoted turn inside the open transaction. Handed to the running
 * turn, it leaves the queue there and then, so its text goes once, as the
 * running turn's. Otherwise it goes first in the queue, and the result names
 * the running turn for the interrupt when the caller asked for one.
 */
const placePromotedTurn = (
  database: QueueDatabase,
  input: PromoteTurnInput,
  write: { readonly recordedAt: string; readonly row: TurnRow },
): Readonly<Record<string, unknown>> => {
  const { recordedAt, row } = write;
  const { interruptRunning, steerInto } = input;
  const running = readRunningTurnId(database, row.sessionId);
  if (steerInto !== undefined && running === steerInto) {
    completeSteeredTurnInOpenTransaction(database, {
      recordedAt,
      row,
      steerInto,
    });
    return { path: "native", sourceTurnId: steerInto };
  }
  moveTurnToQueueFront(database, row.id);
  reviseQueuedTurn(database, { recordedAt, row });
  return running === undefined || interruptRunning !== true
    ? {}
    : {
        interruptAt: readSession(database, row.sessionId).revision,
        path: "interrupt-restart",
        sourceTurnId: running,
      };
};

const settlePromote = (
  database: QueueDatabase,
  input: PromoteTurnInput,
  recordedAt: string,
): PersistedCommandResult => {
  const existing = findQueueChange(database, input, "turn.queue.promote");
  if (existing !== undefined) return existing;
  const { parameters } = input;
  const { queued, row } = readQueueStanding(database, parameters, "promote");
  const { interruptAt, ...placed } = queued
    ? placePromotedTurn(database, input, { recordedAt, row })
    : {};
  return commitCommandInCurrentTransaction(
    database,
    queueChangeCommand(database, input, {
      aggregateType: "turn-promote",
      event: placed,
      eventType: queued ? "turn.promoted" : "turn.promote.lost",
      method: "turn.queue.promote",
      result: {
        ...placed,
        ...(interruptAt === undefined ? {} : { interruptAt }),
        outcome: queued ? "promoted" : "already_dispatched",
      },
      row,
    }),
    recordedAt,
  );
};

/**
 * Promotes one queued turn, or reports that a dispatch got there first, as a
 * cancel does: the outcome is `already_dispatched`, the receipt stays on
 * record and nothing changes. A promoted turn goes first in the queue, ahead
 * of the turns that stood before it, which keep their order. A turn that
 * ended failed gets the refusal `turn_not_queued`. The same command ID
 * replays its receipt before anything changes.
 */
export const promoteQueuedTurn = (
  database: QueueDatabase,
  input: PromoteTurnInput,
  recordedAt: string,
): PromotedTurn =>
  promotedTurn(
    database,
    input.parameters.commandId,
    inImmediateTransaction(database, () =>
      settlePromote(database, input, recordedAt),
    ),
  );
