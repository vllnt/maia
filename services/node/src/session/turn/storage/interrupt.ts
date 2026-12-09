import type { DatabaseSync } from "node:sqlite";

import { type CommandReceipt, type Turn, turnSchema } from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { appendEvent } from "../../../events/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { markSessionActivity } from "../../activity/index.js";
import { recordChildWake } from "../../parent-wake/storage/index.js";
import { sessionRuntimePolicy } from "../../runtime/index.js";
import {
  readSession,
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../../storage/record/index.js";

import { interruptTurn } from "./lifecycle.js";
import {
  readTurn,
  readTurnRow,
  statementWithBigInts,
  type TurnRow,
} from "./record.js";

export const TURN_INTERRUPT_METHOD = "turn.interrupt" as const;
export const TURN_INTERRUPT_AGGREGATE_TYPE = "turn-interrupt" as const;

const strictDecodeOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const;

const identifierSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const revisionSchema = Schema.String.check(
  Schema.isBetweenLength(1, 19),
  Schema.isPattern(/^(?:0|[1-9]\d*)$/u),
);
const turnInterruptParametersSchema = Schema.Struct({
  commandId: identifierSchema,
  expectedRevision: revisionSchema,
  turnId: identifierSchema,
});
const decodeTurnInterruptParameters = Schema.decodeUnknownSync(
  turnInterruptParametersSchema,
  strictDecodeOptions,
);

const persistPhaseSchema = Schema.Literals([
  "outcome-unknown",
  "prepared",
  "settled",
]);
const persistResultSchema = Schema.Struct({
  nativeRequired: Schema.Boolean,
  persistPhase: persistPhaseSchema,
  runtimeTurnId: Schema.optional(Schema.String),
  turn: Schema.Unknown,
});
const decodePersistResult = Schema.decodeUnknownSync(
  persistResultSchema,
  strictDecodeOptions,
);
const phaseSchema = Schema.Literals([
  "acknowledged",
  "dispatching",
  "outcome-unknown",
  "prepared",
  "settled",
]);
const phaseRowSchema = Schema.Struct({ phase: phaseSchema });
const decodePhaseRow = Schema.decodeUnknownSync(phaseRowSchema);
const commandIdRowSchema = Schema.Struct({
  commandId: Schema.String,
});
const decodeCommandIdRow = Schema.decodeUnknownSync(commandIdRowSchema);
const countRowSchema = Schema.Struct({ value: Schema.Number });
const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);
const interruptReceiptRowSchema = Schema.Struct({
  actorId: Schema.String,
  aggregateRevision: Schema.BigInt,
  createdAt: Schema.String,
  eventCursor: Schema.BigInt,
  method: Schema.String,
  receiptId: Schema.String,
  requestDigest: Schema.String,
  resultJson: Schema.String,
  targetId: Schema.String,
  targetType: Schema.String,
});
const decodeInterruptReceiptRow = Schema.decodeUnknownSync(
  interruptReceiptRowSchema,
);

export type TurnInterruptParameters = typeof turnInterruptParametersSchema.Type;
export type TurnInterruptPhase =
  "acknowledged" | "dispatching" | "outcome-unknown" | "prepared" | "settled";

export type TurnInterruptResult = {
  readonly delivery: "duplicate" | "new";
  readonly method: typeof TURN_INTERRUPT_METHOD;
  readonly nativeRequired: boolean;
  readonly phase: TurnInterruptPhase;
  readonly receipt: CommandReceipt;
  readonly runtimeTurnId?: string;
  readonly turn: Turn;
};

export type TurnInterruptCommand = {
  readonly commandId: string;
  readonly nativeRequired: boolean;
  readonly phase: TurnInterruptPhase;
  readonly receipt: CommandReceipt;
  readonly runtimeTurnId?: string;
  readonly turn: Turn;
};

export type TurnInterruptClaim =
  | {
      readonly commandId: string;
      readonly kind: "claimed";
      readonly runtimeTurnId: string;
      readonly sessionId: string;
      readonly turnId: string;
    }
  | {
      readonly commandId: string;
      readonly kind: "not-dispatchable";
      readonly phase: TurnInterruptPhase;
      readonly reason:
        "already-settled" | "not-prepared" | "not-running" | "outcome-unknown";
    };

export type TurnInterruptRuntimeSettlement =
  | {
      readonly command: TurnInterruptCommand;
      readonly kind: "command";
    }
  | {
      readonly kind: "direct";
      readonly turn: Turn;
    };

type PrepareTurnInterruptInput = {
  readonly actorId: string;
  readonly parameters: TurnInterruptParameters;
  readonly requestDigest: string;
};

type PersistPhase = typeof persistPhaseSchema.Type;
type PersistSnapshot = {
  readonly nativeRequired: boolean;
  readonly persistPhase: PersistPhase;
  readonly runtimeTurnId?: string;
  readonly turn: Turn;
};

const eventTypeForPhase = (phase: TurnInterruptPhase): string => {
  switch (phase) {
    case "acknowledged":
      return "turn.interrupt.acknowledged";
    case "dispatching":
      return "turn.interrupt.dispatching";
    case "outcome-unknown":
      return "turn.interrupt.outcome-unknown";
    case "prepared":
      return "turn.interrupt.prepared";
    case "settled":
      return "turn.interrupt.settled";
  }
};

const IN_FLIGHT_PHASES = [
  "acknowledged",
  "dispatching",
  "prepared",
] as const satisfies readonly TurnInterruptPhase[];

const MAXIMUM_IN_FLIGHT_INTERRUPTS =
  sessionRuntimePolicy.maximumSupportedActiveSessions *
  sessionRuntimePolicy.maximumPendingTurnsPerSession;

const asStorageError = (error: unknown, message: string): NodeRuntimeError => {
  if (error instanceof NodeRuntimeError) return error;
  return makeNodeRuntimeError("storage_failed", message);
};

const parseParameters = (raw: unknown): TurnInterruptParameters => {
  try {
    return decodeTurnInterruptParameters(raw);
  } catch (error) {
    throw asStorageError(error, "The turn interrupt parameters are invalid.");
  }
};

const requireChanged = (changes: bigint | number): void => {
  if (changes !== 1 && changes !== 1n) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn changed before its interrupt lifecycle event was persisted.",
      true,
    );
  }
};

const optionalRuntimeTurnId = (
  runtimeTurnId: string | undefined,
): Record<string, never> | { readonly runtimeTurnId: string } =>
  runtimeTurnId === undefined ? {} : { runtimeTurnId };

const parsePersistedTurn = (value: unknown): Turn => {
  try {
    return turnSchema.parse(value);
  } catch (error) {
    throw asStorageError(
      error,
      "The persisted turn interrupt result is invalid.",
    );
  }
};

const decodePersistSnapshot = (resultJson: string): PersistSnapshot => {
  try {
    const decoded = decodePersistResult(JSON.parse(resultJson));
    return {
      nativeRequired: decoded.nativeRequired,
      persistPhase: decoded.persistPhase,
      runtimeTurnId: decoded.runtimeTurnId,
      turn: parsePersistedTurn(decoded.turn),
    };
  } catch (error) {
    throw asStorageError(
      error,
      "The persisted turn interrupt result is invalid.",
    );
  }
};

const resultFromSnapshot = (
  commandId: string,
  persisted: PersistedCommandResult,
  snapshot: PersistSnapshot,
): TurnInterruptResult => ({
  delivery: persisted.duplicate ? "duplicate" : "new",
  method: TURN_INTERRUPT_METHOD,
  nativeRequired: snapshot.nativeRequired,
  phase: snapshot.persistPhase,
  receipt: commandReceiptFromPersisted(commandId, persisted),
  turn: snapshot.turn,
  ...optionalRuntimeTurnId(snapshot.runtimeTurnId),
});

export const turnInterruptResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): TurnInterruptResult =>
  resultFromSnapshot(
    commandId,
    result,
    decodePersistSnapshot(result.resultJson),
  );

const readInterruptPhase = (
  database: DatabaseSync,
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
const recordInterruptPhase = (
  database: DatabaseSync,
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
  database: DatabaseSync,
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

const findExistingTurnInterruptCommandId = (
  database: DatabaseSync,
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

const findExistingPrepare = (
  database: DatabaseSync,
  input: PrepareTurnInterruptInput,
): TurnInterruptResult | undefined => {
  const result = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: input.parameters.commandId,
    method: TURN_INTERRUPT_METHOD,
    requestDigest: input.requestDigest,
  });
  return result === undefined
    ? undefined
    : turnInterruptResultFromCommand(input.parameters.commandId, result);
};

const requireSessionRevision = (
  database: DatabaseSync,
  row: TurnRow,
  expectedRevision: string,
): void => {
  const session = readSession(database, row.sessionId);
  if (session.revision !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session revision changed before the turn interrupt was accepted: the session is now at revision ${session.revision} (an interrupt takes the session revision); retry at it with the same command id.`,
      true,
    );
  }
};

const requireSessionProjection = (database: DatabaseSync, row: TurnRow) => {
  const session = readSession(database, row.sessionId);
  if (BigInt(session.revision) < row.sessionRevision) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The turn revision is ahead of its session.",
    );
  }
  return session;
};

type SessionTurnEventWrite = {
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly eventPayload: unknown;
  readonly eventType: string;
  readonly nextSessionRevision: bigint;
  readonly recordedAt: string;
  readonly sessionId: string;
};

const insertSessionTurnEvent = (input: SessionTurnEventWrite): void => {
  appendEvent(input.database, {
    aggregateId: input.sessionId,
    aggregateSequence: input.nextSessionRevision,
    aggregateType: SESSION_AGGREGATE_TYPE,
    commandId: input.commandId,
    kind: input.eventType,
    payloadJson: JSON.stringify(input.eventPayload),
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
  readonly database: DatabaseSync;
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

type SessionTurnMutation = {
  readonly database: DatabaseSync;
  readonly eventPayload: Readonly<Record<string, unknown>>;
  readonly eventType: string;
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
    commandId: input.row.commandId,
    database: input.database,
    eventPayload: {
      ...sessionRuntimeProfile(session),
      ...input.eventPayload,
    },
    eventType: input.eventType,
    nextSessionRevision,
    recordedAt: input.recordedAt,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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

const updateSteeredTurnSql = `UPDATE session_turns SET state = 'completed', response_text = '',
  (runtime_turn_id, harness, connection_id, model, requested_model,
    runtime_thread_id, activation_command_id) = (
    SELECT runtime_turn_id, harness, connection_id, model, requested_model,
      runtime_thread_id, activation_command_id
    FROM session_turns WHERE turn_id = ? AND state = 'running'),
  revision = ?, session_revision = ?, updated_at = ?
  WHERE turn_id = ? AND state = 'queued' AND revision = ?`;

const updateSteeredTurnRow = (
  database: DatabaseSync,
  input: {
    readonly nextRevision: bigint;
    readonly nextSessionRevision: bigint;
    readonly recordedAt: string;
    readonly row: TurnRow;
    readonly steerInto: string;
  },
): void => {
  const result = database
    .prepare(updateSteeredTurnSql)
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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

const interruptRunningTurnInOpenTransaction = (
  database: DatabaseSync,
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

const persistResultJson = (snapshot: PersistSnapshot): string =>
  JSON.stringify({
    nativeRequired: snapshot.nativeRequired,
    persistPhase: snapshot.persistPhase,
    turn: snapshot.turn,
    ...optionalRuntimeTurnId(snapshot.runtimeTurnId),
  });

const runtimeProfileForTurn = (database: DatabaseSync, turnId: string) => {
  const row = readTurnRow(database, turnId);
  return sessionRuntimeProfile(readSession(database, row.sessionId));
};

const makeInterruptCommand = (input: {
  readonly command: PrepareTurnInterruptInput;
  readonly database: DatabaseSync;
  readonly eventType: string;
  readonly snapshot: PersistSnapshot;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.command.parameters.commandId,
  aggregateType: TURN_INTERRUPT_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    nativeRequired: input.snapshot.nativeRequired,
    phase: input.snapshot.persistPhase,
    ...runtimeProfileForTurn(input.database, input.command.parameters.turnId),
    turnId: input.command.parameters.turnId,
  }),
  eventType: input.eventType,
  expectedRevision: 0n,
  method: TURN_INTERRUPT_METHOD,
  requestDigest: input.command.requestDigest,
  resultJson: persistResultJson(input.snapshot),
  targetId: input.command.parameters.turnId,
  targetType: "turn",
});

const requireNoOtherInterrupt = (
  database: DatabaseSync,
  turnId: string,
  commandId: string,
): void => {
  const existing = findExistingTurnInterruptCommandId(database, turnId);
  if (existing !== undefined && existing !== commandId) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn already has an interrupt command.",
      true,
    );
  }
};

type PreparedDecision = {
  readonly eventType: string;
  readonly mutate: () => void;
  readonly snapshot: PersistSnapshot;
};

type DecisionContext = {
  readonly current: Turn;
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly row: TurnRow;
};

const queuedInterruptDecision = (input: DecisionContext): PreparedDecision => ({
  eventType: eventTypeForPhase("settled"),
  mutate: () => {
    failTurnInOpenTransaction(input.database, {
      reason: "turn_rejected",
      recordedAt: input.recordedAt,
      row: input.row,
      state: "failed",
    });
  },
  snapshot: {
    nativeRequired: false,
    persistPhase: "settled",
    turn: input.current,
  },
});

const dispatchingInterruptDecision = (
  input: DecisionContext,
): PreparedDecision => ({
  eventType: eventTypeForPhase("outcome-unknown"),
  mutate: () => {
    failTurnInOpenTransaction(input.database, {
      reason: "runtime_exited",
      recordedAt: input.recordedAt,
      row: input.row,
      state: "outcome-unknown",
    });
  },
  snapshot: {
    nativeRequired: false,
    persistPhase: "outcome-unknown",
    turn: input.current,
  },
});

const requireStillRunning = (database: DatabaseSync, turnId: string): void => {
  const latest = readTurnRow(database, turnId);
  if (latest.state !== "running" || latest.runtimeTurnId === null) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn is no longer legally interruptible.",
      true,
    );
  }
};

const runningInterruptDecision = (
  database: DatabaseSync,
  row: TurnRow,
  current: Turn,
): PreparedDecision => ({
  eventType: eventTypeForPhase("prepared"),
  mutate: () => {
    requireStillRunning(database, row.id);
  },
  snapshot: {
    nativeRequired: true,
    persistPhase: "prepared",
    runtimeTurnId: row.runtimeTurnId ?? undefined,
    turn: current,
  },
});

const decisionForTurn = (
  database: DatabaseSync,
  row: TurnRow,
  recordedAt: string,
): PreparedDecision => {
  const current = readTurn(database, row.id);
  const context = { current, database, recordedAt, row };
  if (row.state === "queued") {
    return queuedInterruptDecision(context);
  }
  if (row.state === "dispatching") {
    return dispatchingInterruptDecision(context);
  }
  if (row.state === "running" && row.runtimeTurnId !== null) {
    return runningInterruptDecision(database, row, current);
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The turn is no longer legally interruptible.",
    true,
  );
};

const mutatePreparedInterrupt = (context: {
  readonly database: DatabaseSync;
  readonly decision: PreparedDecision;
  readonly input: PrepareTurnInterruptInput;
}): void => {
  const { commandId, expectedRevision, turnId } = context.input.parameters;
  requireNoOtherInterrupt(context.database, turnId, commandId);
  requireSessionRevision(
    context.database,
    readTurnRow(context.database, turnId),
    expectedRevision,
  );
  context.decision.mutate();
  recordInterruptPhase(context.database, {
    commandId,
    phase: context.decision.snapshot.persistPhase,
    revision: 1n,
  });
};

const commitPreparedInterrupt = (context: {
  readonly database: DatabaseSync;
  readonly decision: PreparedDecision;
  readonly input: PrepareTurnInterruptInput;
  readonly recordedAt: string;
}): PersistedCommandResult =>
  commitCommandWithMutation({
    database: context.database,
    input: makeInterruptCommand({
      command: context.input,
      database: context.database,
      eventType: context.decision.eventType,
      snapshot: context.decision.snapshot,
    }),
    mutate: () => {
      mutatePreparedInterrupt(context);
    },
    recordedAt: context.recordedAt,
  });

const requireFreshInterrupt = (
  database: DatabaseSync,
  input: PrepareTurnInterruptInput,
): TurnRow => {
  const row = readTurnRow(database, input.parameters.turnId);
  requireSessionRevision(database, row, input.parameters.expectedRevision);
  requireNoOtherInterrupt(
    database,
    input.parameters.turnId,
    input.parameters.commandId,
  );
  return row;
};

export const prepareTurnInterrupt = (
  database: DatabaseSync,
  rawInput: PrepareTurnInterruptInput,
  recordedAt: string,
): TurnInterruptResult => {
  const input = {
    ...rawInput,
    parameters: parseParameters(rawInput.parameters),
  };
  const existing = findExistingPrepare(database, input);
  if (existing !== undefined) return existing;
  const decision = decisionForTurn(
    database,
    requireFreshInterrupt(database, input),
    recordedAt,
  );
  return turnInterruptResultFromCommand(
    input.parameters.commandId,
    commitPreparedInterrupt({ database, decision, input, recordedAt }),
  );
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
  database: DatabaseSync,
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

const commandFromPersisted = (
  database: DatabaseSync,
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
  database: DatabaseSync,
  commandId: string,
): TurnInterruptCommand => commandFromPersisted(database, commandId);

type InterruptPhaseWrite = {
  readonly commandId: string;
  readonly mutate: () => void;
  readonly nextPhase: TurnInterruptPhase;
  readonly recordedAt: string;
  readonly turnId: string;
};

const appendInterruptPhase = (
  database: DatabaseSync,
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

const nativeDispatchTarget = (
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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
  database: DatabaseSync,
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

const settleInFlightInterruptCommand = (
  database: DatabaseSync,
  current: TurnInterruptCommand,
  recordedAt: string,
): TurnInterruptCommand => {
  appendInterruptPhase(database, {
    commandId: current.commandId,
    mutate: () => {
      const row = readTurnRow(database, current.turn.id);
      interruptRunningTurnInOpenTransaction(database, row, recordedAt);
    },
    nextPhase: "settled",
    recordedAt,
    turnId: current.turn.id,
  });
  return commandFromPersisted(database, current.commandId);
};

const settlePreparedWithoutNative = (
  database: DatabaseSync,
  current: TurnInterruptCommand,
  recordedAt: string,
): TurnInterruptCommand => {
  const row = readTurnRow(database, current.turn.id);
  if (nativeDispatchTarget(row) !== undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A running turn interrupt must be dispatched before it can settle.",
      true,
    );
  }
  appendInterruptPhase(database, {
    commandId: current.commandId,
    mutate: () => {
      readTurnRow(database, current.turn.id);
    },
    nextPhase: "settled",
    recordedAt,
    turnId: current.turn.id,
  });
  return commandFromPersisted(database, current.commandId);
};

export const settleTurnInterrupt = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): TurnInterruptCommand => {
  const current = commandFromPersisted(database, commandId);
  if (current.phase === "settled" || current.phase === "outcome-unknown") {
    return current;
  }
  if (current.phase === "dispatching") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A dispatching turn interrupt cannot settle as interrupted.",
      true,
    );
  }
  if (current.phase === "acknowledged") {
    return settleInFlightInterruptCommand(database, current, recordedAt);
  }
  if (!current.nativeRequired) return current;
  return settlePreparedWithoutNative(database, current, recordedAt);
};

const failClosedRuntimeSettlement = (
  phase: TurnInterruptPhase,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_conflict",
    phase === "prepared"
      ? "A prepared turn interrupt cannot settle from the runtime callback."
      : "The turn interrupt is not in a runtime-settlable phase.",
    true,
  );

export const settleRuntimeTurnInterrupt = (
  database: DatabaseSync,
  turnId: string,
  recordedAt: string,
): TurnInterruptRuntimeSettlement => {
  const commandId = findExistingTurnInterruptCommandId(database, turnId);
  if (commandId === undefined) {
    return {
      kind: "direct",
      turn: interruptTurn(database, turnId, recordedAt),
    };
  }
  const current = commandFromPersisted(database, commandId);
  if (current.phase === "settled" || current.phase === "outcome-unknown") {
    return { command: current, kind: "command" };
  }
  if (current.phase === "dispatching" || current.phase === "acknowledged") {
    return {
      command: settleInFlightInterruptCommand(database, current, recordedAt),
      kind: "command",
    };
  }
  throw failClosedRuntimeSettlement(current.phase);
};

const fenceInFlightTurnIfNeeded = (
  database: DatabaseSync,
  turnId: string,
  recordedAt: string,
): void => {
  const row = readTurnRow(database, turnId);
  if (
    row.state !== "dispatching" &&
    row.state !== "queued" &&
    row.state !== "running"
  ) {
    return;
  }
  failTurnInOpenTransaction(database, {
    reason: "runtime_exited",
    recordedAt,
    row,
    state: "outcome-unknown",
  });
};

export const fenceTurnInterruptUnknown = (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): TurnInterruptCommand => {
  const current = commandFromPersisted(database, commandId);
  if (current.phase === "outcome-unknown") return current;
  if (
    current.phase !== "prepared" &&
    current.phase !== "dispatching" &&
    current.phase !== "acknowledged"
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The turn interrupt is not in a fenceable phase.",
      true,
    );
  }
  appendInterruptPhase(database, {
    commandId,
    mutate: () => {
      fenceInFlightTurnIfNeeded(database, current.turn.id, recordedAt);
    },
    nextPhase: "outcome-unknown",
    recordedAt,
    turnId: current.turn.id,
  });
  return commandFromPersisted(database, commandId);
};

const listInFlightInterruptCommandIds = (
  database: DatabaseSync,
): readonly string[] => {
  const rows = database
    .prepare(
      `SELECT command_id AS commandId FROM turn_interrupts
       WHERE phase IN (?, ?, ?)
       ORDER BY revision, command_id
       LIMIT ?`,
    )
    .all(...IN_FLIGHT_PHASES, MAXIMUM_IN_FLIGHT_INTERRUPTS + 1)
    .map((row) => decodeCommandIdRow(row).commandId);
  if (rows.length > MAXIMUM_IN_FLIGHT_INTERRUPTS) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The recoverable in-flight turn interrupt bound is invalid.",
    );
  }
  return rows;
};

export const reconcileInFlightTurnInterrupts = (
  database: DatabaseSync,
  recordedAt: string,
): number => {
  const commandIds = listInFlightInterruptCommandIds(database);
  commandIds.forEach((commandId) => {
    fenceTurnInterruptUnknown(database, commandId, recordedAt);
  });
  return commandIds.length;
};

export const countTurnInterruptCommands = (database: DatabaseSync): number =>
  decodeCountRow(
    database
      .prepare(
        "SELECT count(*) AS value FROM command_receipts WHERE method = ?",
      )
      .get(TURN_INTERRUPT_METHOD),
  ).value;

export const prepareTurnInterruptEffect = Effect.fn("Turn.interrupt")(
  function* (
    database: DatabaseSync,
    input: PrepareTurnInterruptInput,
    recordedAt: string,
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    return yield* Effect.try({
      catch: (error) =>
        asStorageError(
          error,
          "The Maia turn interrupt could not be persisted.",
        ),
      try: () => prepareTurnInterrupt(database, input, recordedAt),
    });
  },
);

export const claimPreparedTurnInterruptEffect = Effect.fn(
  "Turn.interrupt.claim",
)(function* (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): Effect.fn.Return<TurnInterruptClaim, NodeRuntimeError> {
  return yield* Effect.try({
    catch: (error) =>
      asStorageError(error, "The turn interrupt could not be claimed."),
    try: () => claimPreparedTurnInterrupt(database, commandId, recordedAt),
  });
});

export const acknowledgeTurnInterruptEffect = Effect.fn(
  "Turn.interrupt.acknowledge",
)(function* (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): Effect.fn.Return<TurnInterruptCommand, NodeRuntimeError> {
  return yield* Effect.try({
    catch: (error) =>
      asStorageError(
        error,
        "The turn interrupt acknowledgement could not be persisted.",
      ),
    try: () => acknowledgeTurnInterrupt(database, commandId, recordedAt),
  });
});

export const settleTurnInterruptEffect = Effect.fn("Turn.interrupt.settle")(
  function* (
    database: DatabaseSync,
    commandId: string,
    recordedAt: string,
  ): Effect.fn.Return<TurnInterruptCommand, NodeRuntimeError> {
    return yield* Effect.try({
      catch: (error) =>
        asStorageError(error, "The turn interrupt could not be settled."),
      try: () => settleTurnInterrupt(database, commandId, recordedAt),
    });
  },
);

export const settleRuntimeTurnInterruptEffect = Effect.fn(
  "Turn.interrupt.settleRuntime",
)(function* (
  database: DatabaseSync,
  turnId: string,
  recordedAt: string,
): Effect.fn.Return<TurnInterruptRuntimeSettlement, NodeRuntimeError> {
  return yield* Effect.try({
    catch: (error) =>
      asStorageError(error, "The runtime turn interrupt could not be settled."),
    try: () => settleRuntimeTurnInterrupt(database, turnId, recordedAt),
  });
});

export const fenceTurnInterruptUnknownEffect = Effect.fn(
  "Turn.interrupt.fenceUnknown",
)(function* (
  database: DatabaseSync,
  commandId: string,
  recordedAt: string,
): Effect.fn.Return<TurnInterruptCommand, NodeRuntimeError> {
  return yield* Effect.try({
    catch: (error) =>
      asStorageError(error, "The turn interrupt could not be fenced."),
    try: () => fenceTurnInterruptUnknown(database, commandId, recordedAt),
  });
});

export const readTurnInterruptEffect = Effect.fn("Turn.interrupt.read")(
  function* (
    database: DatabaseSync,
    commandId: string,
  ): Effect.fn.Return<TurnInterruptCommand, NodeRuntimeError> {
    return yield* Effect.try({
      catch: (error) =>
        asStorageError(error, "The turn interrupt could not be read."),
      try: () => readTurnInterrupt(database, commandId),
    });
  },
);
