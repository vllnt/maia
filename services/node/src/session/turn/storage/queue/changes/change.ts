import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import {
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import {
  readSession,
  sessionRuntimeProfile,
} from "../../../../storage/record/index.js";
import { readTurnRow, type TurnRow } from "../../record/index.js";

import type { QueueDatabase } from "./database.js";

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
export const readQueueStanding = (
  database: QueueDatabase,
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
export const findQueueChange = (
  database: QueueDatabase,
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
export const queueChangeCommand = (
  database: QueueDatabase,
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
export const reviseQueuedTurn = (
  database: QueueDatabase,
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
