import type { TurnSendResult } from "@maiaos/protocol";

import type { ExecutorRuntimeService } from "../../../../../harness/conversation/index.js";
import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import type { testRegistration } from "../../../../../testing/fake-runtimes/index.js";
import type { TurnRequestServices } from "../../index.js";

export const startedAt = Date.parse("2026-11-19T10:00:00.000Z");
export const createdAt = "2026-11-19T10:00:00.000Z";
export const actorId = "actor_local_user";

export type Bound = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly input: { readonly text: string; readonly type: "text" };
  readonly turnId: string;
};

export const bound: Bound = {
  commandId: "command_steer_01",
  expectedRevision: "4",
  input: { text: "Use the other API.", type: "text" },
  turnId: "turn_held",
};

export const heldTurn: Extract<
  TurnSendResult["turn"],
  { readonly state: "running" }
> = {
  createdAt,
  id: bound.turnId,
  input: { text: "Draft the plan.", type: "text" },
  revision: "2",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "running",
  updatedAt: createdAt,
};

export const sentTurn: TurnSendResult["turn"] = {
  ...heldTurn,
  id: "turn_steered",
  input: bound.input,
  revision: "1",
  sessionRevision: "5",
  state: "queued",
};

export const sent: TurnSendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId,
    aggregateRevision: "5",
    commandId: bound.commandId,
    createdAt,
    eventCursor: "5",
    method: "turn.send",
    receiptId: "receipt_steer_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: sentTurn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn: sentTurn,
};

export const recordedSend = {
  actorId,
  aggregateRevision: sent.receipt.aggregateRevision,
  createdAt,
  duplicate: true,
  eventCursor: sent.receipt.eventCursor,
  method: "turn.send",
  receiptId: sent.receipt.receiptId,
  resultJson: JSON.stringify(sentTurn),
  targetId: sentTurn.id,
  targetType: "turn",
} as const;

export const runtimeTurnId = "runtime_turn_held";

export type Steer = Parameters<ExecutorRuntimeService["steerRunningTurn"]>[0];

export const interruptReached = makeNodeRuntimeError(
  "internal_error",
  "The turn interrupt was reached.",
);

export const alreadyUsed = makeNodeRuntimeError(
  "storage_conflict",
  "The command identifier was already used for different input.",
);

export type World = {
  /** Whether the Session's executor lacks a capability, by registration. */
  readonly capabilities?: Parameters<typeof testRegistration>[2];
  readonly memory?: TurnRequestServices["memoryHeadroom"];
  /** The executor declares steer, so a steer takes the native path. */
  readonly native?: boolean;
  /** The Session has no executor. */
  readonly noExecutor?: boolean;
  /** The send a Node already recorded under the command ID. */
  readonly recorded?: boolean;
  readonly revision?: string;
  readonly state?: "dispatching" | "interrupted" | "queued" | "running";
  /** The Node's ledger says the turn runs, but its executor no longer holds it live. */
  readonly unheld?: boolean;
};

export const NATIVE_CAPABILITIES = {
  interrupt: true,
  queue: true,
  steer: true,
  turnStart: true,
} as const;

/** The executor's command table: a steer carries none of these, in any class (D-327). */
export const STEER_COMMANDS = {
  commands: [
    { class: "mutating", name: "compact" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
  ],
  from: "1.0.0",
  transport: "test",
} as const;
