import type { Turn } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../../../storage/journal/index.js";
import {
  readSession,
  refuseHeldSwitchFence,
} from "../../../../storage/record/index.js";
import { readTurn, readTurnRow, type TurnRow } from "../../record/index.js";

import {
  eventTypeForPhase,
  type InterruptDatabase,
  optionalRuntimeTurnId,
  parseParameters,
  type PersistSnapshot,
  type PrepareTurnInterruptInput,
  TURN_INTERRUPT_AGGREGATE_TYPE,
  TURN_INTERRUPT_METHOD,
  type TurnInterruptResult,
  turnInterruptResultFromCommand,
} from "./contract.js";
import {
  findExistingTurnInterruptCommandId,
  recordInterruptPhase,
  runtimeProfileForTurn,
} from "./phases.js";
import { failTurnInOpenTransaction } from "./turn-rows.js";

const findExistingPrepare = (
  database: InterruptDatabase,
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
  database: InterruptDatabase,
  row: TurnRow,
  expectedRevision: string,
): void => {
  const session = readSession(database, row.sessionId);
  refuseHeldSwitchFence(database, session.id);
  if (session.revision !== expectedRevision) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The session revision changed before the turn interrupt was accepted: the session is now at revision ${session.revision} (an interrupt takes the session revision); retry at it with the same command id.`,
      true,
    );
  }
};

const persistResultJson = (snapshot: PersistSnapshot): string =>
  JSON.stringify({
    nativeRequired: snapshot.nativeRequired,
    persistPhase: snapshot.persistPhase,
    turn: snapshot.turn,
    ...optionalRuntimeTurnId(snapshot.runtimeTurnId),
  });

const makeInterruptCommand = (input: {
  readonly command: PrepareTurnInterruptInput;
  readonly database: InterruptDatabase;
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
  database: InterruptDatabase,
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
  readonly database: InterruptDatabase;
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

const requireStillRunning = (
  database: InterruptDatabase,
  turnId: string,
): void => {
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  readonly database: InterruptDatabase;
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
  readonly database: InterruptDatabase;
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
