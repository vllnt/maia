import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { TurnSendParameters } from "@maiaos/protocol";
import {
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  SESSION_ROLE_DENIED_ERROR_CODE,
  type TurnCancelParameters,
  type TurnCancelResult,
  turnCancelResultSchema,
  type TurnQueueEditParameters,
  type TurnQueueEditResult,
  turnQueueEditResultSchema,
  type TurnQueueListResult,
  turnQueueListResultSchema,
  type TurnQueuePromoteParameters,
  type TurnQueuePromoteResult,
  turnQueuePromoteResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../../storage/journal/index.js";
import { inImmediateTransaction } from "../../../../storage/transaction/index.js";
import {
  readSession,
  sessionRuntimeProfile,
} from "../../../storage/record/index.js";
import { readDueUsageLimitRows } from "../../../usage-limit/index.js";
import {
  completeSteeredTurnInOpenTransaction,
  failTurnInOpenTransaction,
} from "../lifecycle/index.js";
import { moveTurnToQueueFront, readRunningTurnId } from "../lifecycle/index.js";
import type { CheckedTurnSendParameters } from "../record/index.js";
import { readTurnAttachmentContent } from "../record/index.js";
import {
  decodeTurnRow,
  readTurn,
  readTurnRow,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "../record/index.js";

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
 * What a cancel, a promote or an edit finds once it holds the write lock. It
 * changes a queued turn at the revision asked. A turn that left the queue
 * first is already dispatched, and one that ended failed has nothing left to
 * change. The change compares the turn's own revision, not the Session's, so
 * another send or an unrelated turn event never makes it stale.
 */
const queueStanding = (
  row: TurnRow,
  expectedRevision: string,
  change: "cancel" | "edit" | "promote",
): "already_dispatched" | "queued" => {
  if (row.state === "failed")
    throw makeNodeRuntimeError(
      "turn_not_queued",
      "The turn already ended as failed.",
    );
  if (row.state !== "queued") return "already_dispatched";
  if (row.revision.toString() !== expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The turn changed before the ${change} was accepted: it is now at revision ${row.revision.toString()}; retry at it with the same command id.`,
      true,
    );
  return "queued";
};

/** The turn a queue change decides on, and whether it still waits at the revision asked. */
const readQueueStanding = (
  database: DatabaseSync,
  parameters: {
    readonly expectedRevision: string;
    readonly turnId: string;
  },
  change: "cancel" | "edit" | "promote",
): { readonly queued: boolean; readonly row: TurnRow } => {
  const row = readTurnRow(database, parameters.turnId);
  const standing = queueStanding(row, parameters.expectedRevision, change);
  return { queued: standing === "queued", row };
};

type QueueChange = {
  readonly aggregateType: "turn-cancel" | "turn-edit" | "turn-promote";
  /** What the event says beside the runtime profile and the turn's ID. */
  readonly event?: Readonly<Record<string, unknown>>;
  readonly eventType: string;
  readonly method: "turn.cancel" | "turn.queue.edit" | "turn.queue.promote";
  /** What the stored result says beside the turn's ID. */
  readonly result: Readonly<Record<string, unknown>>;
  readonly row: TurnRow;
};

type QueueChangeInput = {
  readonly actorId: string;
  readonly parameters: { readonly commandId: string };
  readonly requestDigest: string;
};

/** The receipt the same command ID already holds, which replays before anything changes. */
const findQueueChange = (
  database: DatabaseSync,
  input: QueueChangeInput,
  method: QueueChange["method"],
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method,
    requestDigest: input.requestDigest,
  });

/**
 * The receipt of one queue change. Each command ID owns one journal stream,
 * as a cancel's always did, so the change needs no Session revision.
 */
const queueChangeCommand = (
  database: DatabaseSync,
  input: QueueChangeInput,
  change: QueueChange,
): Omit<PersistedCommand, "expectedRevision"> => ({
  actorId: input.actorId,
  aggregateId: input.parameters.commandId,
  aggregateType: change.aggregateType,
  commandId: input.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    ...sessionRuntimeProfile(readSession(database, change.row.sessionId)),
    ...change.event,
    turnId: change.row.id,
  }),
  eventType: change.eventType,
  method: change.method,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({ ...change.result, turnId: change.row.id }),
  targetId: change.row.id,
  targetType: "turn",
});

/** Advances a queued turn's revision, with new text when an edit gives some. */
const reviseQueuedTurn = (
  database: DatabaseSync,
  input: {
    readonly recordedAt: string;
    readonly row: TurnRow;
    readonly text?: string;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET input_text = ?,
       revision = revision + 1, updated_at = ?
       WHERE turn_id = ? AND state = 'queued' AND revision = ?`,
    )
    .run(
      input.text ?? input.row.inputText,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  if (result.changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn changed before the queue change was accepted.",
      true,
    );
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
const queuedBy = (database: DatabaseSync, turnId: string): unknown =>
  database
    .prepare(
      `SELECT actor_id AS actorId FROM command_receipts
       WHERE method = 'turn.send' AND target_type = 'turn' AND target_id = ?`,
    )
    .get(turnId)?.actorId;

/** Refuses an actor held to its own turns an edit of a turn someone else queued. */
const requireOwnTurn = (database: DatabaseSync, input: EditTurnInput): void => {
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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

export const readDueUsageLimitTurns = (database: DatabaseSync, now: string) =>
  readDueUsageLimitRows(database, now).map(
    ({ inputText, revision, sessionId, turnId }) => {
      const files = readTurnAttachmentContent(database, turnId);
      const parameters = {
        ...(files.length === 0
          ? {}
          : {
              attachments: files.map(({ content, mediaType, name }) => ({
                data: Buffer.from(content).toString("base64"),
                mediaType,
                name,
              })),
            }),
        commandId: `usage_retry.${turnId}`,
        expectedRevision: revision,
        input: { text: inputText, type: "text" },
        sessionId,
      } satisfies TurnSendParameters;
      return { parameters, turnId };
    },
  );
