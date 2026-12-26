import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import { readTurnRow } from "../record/index.js";

import {
  acknowledgeTurnInterrupt,
  appendInterruptPhase,
  asStorageError,
  claimPreparedTurnInterrupt,
  commandFromPersisted,
  decodeCommandIdRow,
  decodeCountRow,
  failTurnInOpenTransaction,
  findExistingTurnInterruptCommandId,
  IN_FLIGHT_PHASES,
  type InterruptDatabase,
  interruptRunningTurnInOpenTransaction,
  MAXIMUM_IN_FLIGHT_INTERRUPTS,
  nativeDispatchTarget,
  prepareTurnInterrupt,
  type PrepareTurnInterruptInput,
  readTurnInterrupt,
  TURN_INTERRUPT_METHOD,
  type TurnInterruptClaim,
  type TurnInterruptCommand,
  type TurnInterruptPhase,
  type TurnInterruptResult,
  type TurnInterruptRuntimeSettlement,
} from "./interrupt-command/index.js";
import { interruptTurn } from "./lifecycle.js";

export type {
  TurnInterruptClaim,
  TurnInterruptCommand,
  TurnInterruptParameters,
  TurnInterruptPhase,
  TurnInterruptResult,
  TurnInterruptRuntimeSettlement,
} from "./interrupt-command/index.js";
export {
  acknowledgeTurnInterrupt,
  claimPreparedTurnInterrupt,
  completeSteeredTurnInOpenTransaction,
  failTurnInOpenTransaction,
  prepareTurnInterrupt,
  readTurnInterrupt,
  TURN_INTERRUPT_AGGREGATE_TYPE,
  TURN_INTERRUPT_METHOD,
  turnInterruptResultFromCommand,
} from "./interrupt-command/index.js";

const settleInFlightInterruptCommand = (
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
  recordedAt: string,
): number => {
  const commandIds = listInFlightInterruptCommandIds(database);
  commandIds.forEach((commandId) => {
    fenceTurnInterruptUnknown(database, commandId, recordedAt);
  });
  return commandIds.length;
};

export const countTurnInterruptCommands = (
  database: InterruptDatabase,
): number =>
  decodeCountRow(
    database
      .prepare(
        "SELECT count(*) AS value FROM command_receipts WHERE method = ?",
      )
      .get(TURN_INTERRUPT_METHOD),
  ).value;

export const prepareTurnInterruptEffect = Effect.fn("Turn.interrupt")(
  function* (
    database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
    database: InterruptDatabase,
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
  database: InterruptDatabase,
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
  database: InterruptDatabase,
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
    database: InterruptDatabase,
    commandId: string,
  ): Effect.fn.Return<TurnInterruptCommand, NodeRuntimeError> {
    return yield* Effect.try({
      catch: (error) =>
        asStorageError(error, "The turn interrupt could not be read."),
      try: () => readTurnInterrupt(database, commandId),
    });
  },
);
