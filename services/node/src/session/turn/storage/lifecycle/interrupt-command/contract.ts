import type { DatabaseSync } from "node:sqlite";

import { type CommandReceipt, type Turn, turnSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../../../../storage/journal/index.js";
import { sessionRuntimePolicy } from "../../../../runtime/index.js";
import { interruptReceiptRowSchema } from "../interrupt-receipt/index.js";

/** The database handle the interrupt modules take. */
export type InterruptDatabase = DatabaseSync;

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
export const decodePhaseRow = Schema.decodeUnknownSync(phaseRowSchema);
const commandIdRowSchema = Schema.Struct({
  commandId: Schema.String,
});
export const decodeCommandIdRow = Schema.decodeUnknownSync(commandIdRowSchema);
const countRowSchema = Schema.Struct({ value: Schema.Number });
export const decodeCountRow = Schema.decodeUnknownSync(countRowSchema);
export const decodeInterruptReceiptRow = Schema.decodeUnknownSync(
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

export type PrepareTurnInterruptInput = {
  readonly actorId: string;
  readonly parameters: TurnInterruptParameters;
  readonly requestDigest: string;
};

type PersistPhase = typeof persistPhaseSchema.Type;
export type PersistSnapshot = {
  readonly nativeRequired: boolean;
  readonly persistPhase: PersistPhase;
  readonly runtimeTurnId?: string;
  readonly turn: Turn;
};

export const eventTypeForPhase = (phase: TurnInterruptPhase): string => {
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

export const IN_FLIGHT_PHASES = [
  "acknowledged",
  "dispatching",
  "prepared",
] as const satisfies readonly TurnInterruptPhase[];

export const MAXIMUM_IN_FLIGHT_INTERRUPTS =
  sessionRuntimePolicy.maximumSupportedActiveSessions *
  sessionRuntimePolicy.maximumPendingTurnsPerSession;

export const asStorageError = (
  error: unknown,
  message: string,
): NodeRuntimeError => {
  if (error instanceof NodeRuntimeError) return error;
  return makeNodeRuntimeError("storage_failed", message);
};

export const parseParameters = (raw: unknown): TurnInterruptParameters => {
  try {
    return decodeTurnInterruptParameters(raw);
  } catch (error) {
    throw asStorageError(error, "The turn interrupt parameters are invalid.");
  }
};

export const optionalRuntimeTurnId = (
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

export const decodePersistSnapshot = (resultJson: string): PersistSnapshot => {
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
