import { appendEvent } from "../../../../../events/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";
import { advanceSignedSqliteInteger } from "../../../../../storage/journal/index.js";
import { markSessionActivity } from "../../../../activity/index.js";
import { recordChildWake } from "../../../../parent-wake/storage/index.js";
import {
  readSession,
  SESSION_AGGREGATE_TYPE,
  type SessionEventWrite,
  sessionRuntimeProfile,
} from "../../../../storage/record/index.js";
import type { TurnRow } from "../../record/index.js";

import type { InterruptDatabase } from "./contract.js";

const requireChanged = (changes: bigint | number): void => {
  if (changes !== 1 && changes !== 1n) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn changed before its interrupt lifecycle event was persisted.",
      true,
    );
  }
};

const requireSessionProjection = (
  database: InterruptDatabase,
  row: TurnRow,
) => {
  const session = readSession(database, row.sessionId);
  if (BigInt(session.revision) < row.sessionRevision) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn revision is ahead of its session.",
    );
  }
  return session;
};

type SessionTurnEventWrite = SessionEventWrite & {
  readonly commandId: string;
  readonly database: InterruptDatabase;
  readonly nextSessionRevision: bigint;
  readonly recordedAt: string;
  readonly runtimeProfile: ReturnType<typeof sessionRuntimeProfile>;
  readonly sessionId: string;
};

const insertSessionTurnEvent = (input: SessionTurnEventWrite): void => {
  appendEvent(input.database, {
    aggregateId: input.sessionId,
    aggregateSequence: input.nextSessionRevision,
    aggregateType: SESSION_AGGREGATE_TYPE,
    commandId: input.commandId,
    kind: input.eventType,
    payloadJson: JSON.stringify({
      ...input.runtimeProfile,
      ...input.eventPayload,
    }),
    recordedAt: input.recordedAt,
    version: 1,
  });
  input.database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES (?, ?, ?)
       ON CONFLICT(aggregate_type, aggregate_id)
       DO UPDATE SET revision = excluded.revision`,
    )
    .run(SESSION_AGGREGATE_TYPE, input.sessionId, input.nextSessionRevision);
};

const updateSessionRevision = (input: {
  readonly database: InterruptDatabase;
  readonly expectedRevision: bigint;
  readonly nextRevision: bigint;
  readonly recordedAt: string;
  readonly sessionId: string;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE sessions SET revision = ?, updated_at = ?
       WHERE session_id = ? AND revision = ?`,
    )
    .run(
      input.nextRevision,
      input.recordedAt,
      input.sessionId,
      input.expectedRevision,
    );
  requireChanged(result.changes);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};

type SessionTurnMutation = SessionEventWrite & {
  readonly database: InterruptDatabase;
  readonly mutateTurn: (revisions: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
  }) => void;
  readonly recordedAt: string;
  readonly row: TurnRow;
};

const applySessionTurnMutation = (input: SessionTurnMutation): void => {
  const session = requireSessionProjection(input.database, input.row);
  const nextRevision = advanceSignedSqliteInteger(input.row.revision);
  const sessionRevision = BigInt(session.revision);
  const nextSessionRevision = advanceSignedSqliteInteger(sessionRevision);
  input.mutateTurn({ nextRevision, nextSessionRevision });
  updateSessionRevision({
    database: input.database,
    expectedRevision: sessionRevision,
    nextRevision: nextSessionRevision,
    recordedAt: input.recordedAt,
    sessionId: input.row.sessionId,
  });
  insertSessionTurnEvent({
    ...input,
    commandId: input.row.commandId,
    nextSessionRevision,
    runtimeProfile: sessionRuntimeProfile(session),
    sessionId: input.row.sessionId,
  });
};

type FailTurnWrite = {
  readonly reason: "runtime_exited" | "turn_rejected";
  readonly recordedAt: string;
  readonly row: TurnRow;
  readonly state: "failed" | "outcome-unknown";
};

const updateFailedTurnRow = (
  database: InterruptDatabase,
  input: FailTurnWrite & {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = ?, failure_reason = ?, revision = ?,
       session_revision = ?, updated_at = ? WHERE turn_id = ?
       AND state IN ('queued', 'dispatching', 'running') AND revision = ?`,
    )
    .run(
      input.state,
      input.reason,
      input.nextRevision,
      input.nextSessionRevision,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  requireChanged(result.changes);
};

export const failTurnInOpenTransaction = (
  database: InterruptDatabase,
  input: FailTurnWrite,
): void => {
  applySessionTurnMutation({
    database,
    eventPayload: {
      reason: input.reason,
      state: input.state,
      turnId: input.row.id,
    },
    eventType: "turn.failed",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      updateFailedTurnRow(database, {
        ...input,
        nextRevision,
        nextSessionRevision,
      });
    },
    recordedAt: input.recordedAt,
    row: input.row,
  });
  recordChildWake(database, {
    childSessionId: input.row.sessionId,
    childTurnId: input.row.id,
    reason: "turn",
    recordedAt: input.recordedAt,
    state: input.state,
  });
};

/**
 * Ends a queued turn whose text a promote hands to the running turn
 * `steerInto`: it leaves the queue as `completed` in that turn's runtime
 * turn, with no response of its own, under the lock that found it queued, so
 * no dispatch, edit or cancel reaches it again.
 */
export const completeSteeredTurnInOpenTransaction = (
  database: InterruptDatabase,
  input: {
    readonly recordedAt: string;
    readonly row: TurnRow;
    readonly steerInto: string;
  },
): void => {
  const { recordedAt, row, steerInto } = input;
  applySessionTurnMutation({
    database,
    eventPayload: { sourceTurnId: steerInto, turnId: row.id },
    eventType: "turn.steered",
    mutateTurn: (revisions) => {
      updateSteeredTurnRow(database, { ...revisions, ...input });
    },
    recordedAt,
    row,
  });
};

const steeredAttributionColumns =
  "runtime_turn_id, harness, connection_id, model, requested_model, runtime_thread_id, activation_command_id";

const updateSteeredTurnRow = (
  database: InterruptDatabase,
  input: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly recordedAt: string;
    readonly row: TurnRow;
    readonly steerInto: string;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = 'completed', response_text = '',
         (${steeredAttributionColumns}) = (
           SELECT ${steeredAttributionColumns}
           FROM session_turns WHERE turn_id = ? AND state = 'running'),
         revision = ?, session_revision = ?, updated_at = ?
       WHERE turn_id = ? AND state = 'queued' AND revision = ?`,
    )
    .run(
      input.steerInto,
      input.nextRevision,
      input.nextSessionRevision,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  requireChanged(result.changes);
};

const updateInterruptedTurnRow = (
  database: InterruptDatabase,
  input: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly recordedAt: string;
    readonly row: TurnRow;
  },
): void => {
  const result = database
    .prepare(
      `UPDATE session_turns SET state = 'interrupted', revision = ?,
       session_revision = ?, updated_at = ?
       WHERE turn_id = ? AND state = 'running' AND revision = ?`,
    )
    .run(
      input.nextRevision,
      input.nextSessionRevision,
      input.recordedAt,
      input.row.id,
      input.row.revision,
    );
  requireChanged(result.changes);
};

const applyInterruptedTurnMutation = (
  database: InterruptDatabase,
  row: TurnRow,
  recordedAt: string,
): void => {
  applySessionTurnMutation({
    database,
    eventPayload: { turnId: row.id },
    eventType: "turn.interrupted",
    mutateTurn: ({ nextRevision, nextSessionRevision }) => {
      updateInterruptedTurnRow(database, {
        nextRevision,
        nextSessionRevision,
        recordedAt,
        row,
      });
    },
    recordedAt,
    row,
  });
  recordChildWake(database, {
    childSessionId: row.sessionId,
    childTurnId: row.id,
    reason: "turn",
    recordedAt,
    state: "interrupted",
  });
};

export const interruptRunningTurnInOpenTransaction = (
  database: InterruptDatabase,
  row: TurnRow,
  recordedAt: string,
): boolean => {
  if (row.state !== "running" || row.runtimeTurnId === null) return false;
  try {
    applyInterruptedTurnMutation(database, row, recordedAt);
    return true;
  } catch (error) {
    if (
      error instanceof NodeRuntimeError &&
      error.code === "storage_conflict"
    ) {
      return false;
    }
    throw error;
  }
};
