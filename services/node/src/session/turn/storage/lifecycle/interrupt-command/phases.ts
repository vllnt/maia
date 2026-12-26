import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import {
  appendFollowUpEventWithMutation,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import {
  readSession,
  sessionRuntimeProfile,
} from "../../../../storage/record/index.js";
import {
  readTurn,
  readTurnRow,
  statementWithBigInts,
  type TurnRow,
} from "../../record/index.js";
import type { interruptReceiptRowSchema } from "../interrupt-receipt/index.js";

import {
  decodeCommandIdRow,
  decodeInterruptReceiptRow,
  decodePersistSnapshot,
  decodePhaseRow,
  eventTypeForPhase,
  type InterruptDatabase,
  optionalRuntimeTurnId,
  TURN_INTERRUPT_AGGREGATE_TYPE,
  TURN_INTERRUPT_METHOD,
  type TurnInterruptClaim,
  type TurnInterruptCommand,
  type TurnInterruptPhase,
} from "./contract.js";

const readInterruptPhase = (
  database: InterruptDatabase,
  commandId: string,
): TurnInterruptPhase => {
  const row = database
    .prepare("SELECT phase FROM turn_interrupts WHERE command_id = ?")
    .get(commandId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn interrupt command is missing its durable phase.",
    );
  }
  return decodePhaseRow(row).phase;
};

/** Keeps the phase and revision of an interrupt command, written with its event. */
export const recordInterruptPhase = (
  database: InterruptDatabase,
  input: {
    readonly commandId: string;
    readonly phase: TurnInterruptPhase;
    readonly revision: bigint;
  },
): void => {
  database
    .prepare(
      `INSERT INTO turn_interrupts(command_id, phase, revision)
       VALUES (?, ?, ?)
       ON CONFLICT(command_id)
       DO UPDATE SET phase = excluded.phase, revision = excluded.revision`,
    )
    .run(input.commandId, input.phase, input.revision);
};

const readInterruptAggregateRevision = (
  database: InterruptDatabase,
  commandId: string,
): bigint => {
  const row = statementWithBigInts(
    database,
    `SELECT revision FROM aggregate_revisions
     WHERE aggregate_type = ? AND aggregate_id = ?`,
  ).get(TURN_INTERRUPT_AGGREGATE_TYPE, commandId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn interrupt aggregate revision is missing.",
    );
  }
  return Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.BigInt }))(
    row,
  ).revision;
};

export const findExistingTurnInterruptCommandId = (
  database: InterruptDatabase,
  turnId: string,
): string | undefined => {
  const rows = database
    .prepare(
      `SELECT command_id AS commandId FROM command_receipts
       WHERE method = ? AND target_id = ? LIMIT 2`,
    )
    .all(TURN_INTERRUPT_METHOD, turnId);
  if (rows.length > 1) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn has more than one interrupt command.",
    );
  }
  const row = rows[0];
  return row === undefined ? undefined : decodeCommandIdRow(row).commandId;
};

export const runtimeProfileForTurn = (
  database: InterruptDatabase,
  turnId: string,
) => {
  const row = readTurnRow(database, turnId);
  return sessionRuntimeProfile(readSession(database, row.sessionId));
};

const INTERRUPT_RECEIPT_SELECT = `SELECT receipt_id AS receiptId, method,
  actor_id AS actorId, request_digest AS requestDigest,
  result_json AS resultJson, event_cursor AS eventCursor,
  created_at AS createdAt, target_type AS targetType, target_id AS targetId,
  aggregate_revision AS aggregateRevision
 FROM command_receipts WHERE command_id = ? AND method = ?`;

const persistedFromReceiptRow = (
  row: typeof interruptReceiptRowSchema.Type,
): PersistedCommandResult => ({
  actorId: row.actorId,
  aggregateRevision: row.aggregateRevision.toString(),
  createdAt: row.createdAt,
  duplicate: false,
  eventCursor: row.eventCursor.toString(),
  method: row.method,
  receiptId: row.receiptId,
  resultJson: row.resultJson,
  targetId: row.targetId,
  targetType: row.targetType,
});

const requirePersistedInterrupt = (
  database: InterruptDatabase,
  commandId: string,
): PersistedCommandResult => {
  const row = statementWithBigInts(database, INTERRUPT_RECEIPT_SELECT).get(
    commandId,
    TURN_INTERRUPT_METHOD,
  );
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The turn interrupt command was not found.",
    );
  }
  return persistedFromReceiptRow(decodeInterruptReceiptRow(row));
};

export const commandFromPersisted = (
  database: InterruptDatabase,
  commandId: string,
): TurnInterruptCommand => {
  const persisted = requirePersistedInterrupt(database, commandId);
  const snapshot = decodePersistSnapshot(persisted.resultJson);
  const phase = readInterruptPhase(database, commandId);
  return {
    commandId,
    nativeRequired: snapshot.nativeRequired,
    phase,
    receipt: commandReceiptFromPersisted(commandId, persisted),
    turn: readTurn(database, persisted.targetId),
    ...optionalRuntimeTurnId(snapshot.runtimeTurnId),
  };
};

export const readTurnInterrupt = (
  database: InterruptDatabase,
  commandId: string,
): TurnInterruptCommand => commandFromPersisted(database, commandId);

type InterruptPhaseWrite = {
  readonly commandId: string;
  readonly mutate: () => void;
  readonly nextPhase: TurnInterruptPhase;
  readonly recordedAt: string;
  readonly turnId: string;
};

export const appendInterruptPhase = (
  database: InterruptDatabase,
  input: InterruptPhaseWrite,
): void => {
  const revision = readInterruptAggregateRevision(database, input.commandId);
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: input.commandId,
      aggregateType: TURN_INTERRUPT_AGGREGATE_TYPE,
      commandId: input.commandId,
      eventPayloadJson: JSON.stringify({
        phase: input.nextPhase,
        ...runtimeProfileForTurn(database, input.turnId),
        turnId: input.turnId,
      }),
      eventType: eventTypeForPhase(input.nextPhase),
      expectedRevision: revision,
    },
    mutate: () => {
      input.mutate();
      recordInterruptPhase(database, {
        commandId: input.commandId,
        phase: input.nextPhase,
        revision: revision + 1n,
      });
    },
    recordedAt: input.recordedAt,
  });
};

export const nativeDispatchTarget = (
  row: TurnRow,
): undefined | { readonly runtimeTurnId: string } =>
  row.state === "running" && row.runtimeTurnId !== null
    ? { runtimeTurnId: row.runtimeTurnId }
    : undefined;

const notDispatchable = (
  commandId: string,
  phase: TurnInterruptPhase,
  reason: Extract<TurnInterruptClaim, { kind: "not-dispatchable" }>["reason"],
): TurnInterruptClaim => ({
  commandId,
  kind: "not-dispatchable",
  phase,
  reason,
});

const claimReason = (
  current: TurnInterruptCommand,
):
  | Extract<TurnInterruptClaim, { kind: "not-dispatchable" }>["reason"]
  | undefined => {
  if (current.phase === "settled") return "already-settled";
  if (current.phase === "outcome-unknown") return "outcome-unknown";
  if (current.phase !== "prepared" || !current.nativeRequired) {
    return "not-prepared";
  }
  return undefined;
};

const requireDispatchTarget = (
  row: TurnRow,
): { readonly runtimeTurnId: string } => {
  const target = nativeDispatchTarget(row);
  if (target === undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn is no longer legally interruptible.",
      true,
    );
  }
  return target;
};

const dispatchPreparedInterrupt = (
  database: InterruptDatabase,
  current: TurnInterruptCommand,
  recordedAt: string,
): TurnInterruptClaim => {
  const row = readTurnRow(database, current.turn.id);
  const target = nativeDispatchTarget(row);
  if (target === undefined) {
    return notDispatchable(current.commandId, current.phase, "not-running");
  }
  appendInterruptPhase(database, {
    commandId: current.commandId,
    mutate: () => {
      requireDispatchTarget(readTurnRow(database, current.turn.id));
    },
    nextPhase: "dispatching",
    recordedAt,
    turnId: current.turn.id,
  });
  return {
    commandId: current.commandId,
    kind: "claimed",
    runtimeTurnId: target.runtimeTurnId,
    sessionId: row.sessionId,
    turnId: current.turn.id,
  };
};

export const claimPreparedTurnInterrupt = (
  database: InterruptDatabase,
  commandId: string,
  recordedAt: string,
): TurnInterruptClaim => {
  const current = commandFromPersisted(database, commandId);
  const blocked = claimReason(current);
  if (blocked !== undefined) {
    return notDispatchable(commandId, current.phase, blocked);
  }
  return dispatchPreparedInterrupt(database, current, recordedAt);
};

export const acknowledgeTurnInterrupt = (
  database: InterruptDatabase,
  commandId: string,
  recordedAt: string,
): TurnInterruptCommand => {
  const current = commandFromPersisted(database, commandId);
  if (current.phase === "acknowledged" || current.phase === "settled") {
    return current;
  }
  if (current.phase !== "dispatching") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn interrupt is not waiting for native acknowledgement.",
      true,
    );
  }
  appendInterruptPhase(database, {
    commandId,
    mutate: () => {
      readTurnRow(database, current.turn.id);
    },
    nextPhase: "acknowledged",
    recordedAt,
    turnId: current.turn.id,
  });
  return commandFromPersisted(database, commandId);
};
