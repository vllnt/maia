import type { TurnSendResult, TurnSteerConfirmResult } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { commandReceiptFromPersisted } from "../../../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../../../storage/journal/index.js";
import { nativeSteerCommand } from "../../storage/index.js";

import { findPersistedTurnSend } from "./admission.js";
import {
  hasPersistedTurnInterrupt,
  interruptTurnRequest,
} from "./interrupt.js";
import {
  LOCAL_USER_ACTOR_ID,
  type SteerConfirmRequest,
  type TurnRequestDatabase,
  type TurnRequestServices,
} from "./runtime/index.js";
import { sendTurnRequest } from "./send.js";
import {
  type SteerBinding,
  steerDigest,
  steerProofBinding,
} from "./steer/index.js";
import {
  liveRuntimeTurnId,
  requireRunning,
  requireSteerable,
  steerConflict,
  steerInterrupt,
  steerSend,
  type SteerTarget,
  steerTarget,
} from "./steer/index.js";

/** The confirmation carries what this Node's preview minted for this actor and path, whatever its age. */
const requireSteerProof = Effect.fn("Turn.requireSteerProof")(function* (
  services: TurnRequestServices,
  parameters: SteerConfirmRequest["parameters"],
  path: string,
) {
  const inputDigest = steerDigest(LOCAL_USER_ACTOR_ID, parameters, path);
  if (
    parameters.inputDigest !== inputDigest ||
    !services.database.previewProofs.matches(
      steerProofBinding(inputDigest, parameters.validUntil),
      parameters.proof,
    )
  )
    return yield* steerConflict(
      "The steer confirmation no longer matches its preview.",
      false,
    );
});

/** A new steer needs its preview unexpired and the turn still running. The Session revision comes next. */
const requireOpenSteer = Effect.fn("Turn.requireOpenSteer")(function* (
  parameters: SteerConfirmRequest["parameters"],
  turn: TurnSendResult["turn"],
) {
  if ((yield* Clock.currentTimeMillis) >= Date.parse(parameters.validUntil))
    return yield* steerConflict(
      "The steer confirmation has expired; preview the steer again.",
      false,
    );
  yield* requireRunning(turn);
});

/**
 * Whether the send and the interrupt of this confirmation both committed, so
 * an exact retry replays their receipts and changes nothing.
 */
const steerCommitted = Effect.fn("Turn.steerCommitted")(function* (
  database: TurnRequestDatabase,
  parameters: SteerConfirmRequest["parameters"],
  sent: TurnSendResult | undefined,
) {
  return (
    sent !== undefined &&
    (yield* hasPersistedTurnInterrupt(
      database,
      steerInterrupt(parameters, sent.turn.sessionRevision),
    ))
  );
});

/** What the preview bound for a native steer; the receipt keeps it as the request digest. */
const nativeSteerDigest = (parameters: SteerBinding): string =>
  steerDigest(LOCAL_USER_ACTOR_ID, parameters, "native");

type NativeSteerOutcome = {
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly persisted: PersistedCommandResult;
  readonly turn: TurnSendResult["turn"];
};

/** What a confirmed native steer returns: the one running turn, which took the input and keeps running. */
const nativeSteerResult = ({
  commandId,
  delivery,
  persisted,
  turn,
}: NativeSteerOutcome): Effect.Effect<
  TurnSteerConfirmResult,
  NodeRuntimeError
> =>
  Effect.try<TurnSteerConfirmResult, NodeRuntimeError>({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted turn-steer receipt is invalid.",
      ),
    try: () => ({
      delivery,
      method: "turn.steer.confirm",
      path: "native",
      receipt: commandReceiptFromPersisted(commandId, persisted),
      source: turn,
      turn,
    }),
  });

/** Gives the input to the live turn through its executor, which reads `duplicate` for a command ID it already took. */
const deliverNativeSteer = Effect.fn("Turn.deliverNativeSteer")(function* (
  { runtime, session, turn }: SteerTarget,
  { commandId, input }: SteerConfirmRequest["parameters"],
) {
  const executor = yield* runtime;
  const runtimeTurnId = yield* liveRuntimeTurnId(executor, turn);
  return yield* executor.steerRunningTurn({
    commandId,
    message: input.text,
    runtimeTurnId,
    sessionId: session.id,
  });
});

/**
 * Delivers a new steer, then commits its receipt. The executor remembers the
 * command IDs it took for the live turn, so a retry after a failed commit
 * reaches it again and reads `duplicate`: the input lands once and the retry
 * records the receipt. A failed delivery commits nothing.
 */
const deliverAndRecordNativeSteer = Effect.fn("Turn.recordNativeSteer")(
  function* (
    services: TurnRequestServices,
    parameters: SteerConfirmRequest["parameters"],
    target: SteerTarget,
  ): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
    const { commandId, turnId } = parameters;
    yield* requireSteerProof(services, parameters, "native");
    yield* requireOpenSteer(parameters, target.turn);
    yield* requireSteerable(services, target.session, parameters);
    const delivered = yield* deliverNativeSteer(target, parameters);
    const committed = yield* services.database.commit(
      nativeSteerCommand({
        actorId: LOCAL_USER_ACTOR_ID,
        commandId,
        requestDigest: nativeSteerDigest(parameters),
        sessionId: target.session.id,
        turnId,
      }),
    );
    return yield* nativeSteerResult({
      commandId,
      delivery:
        delivered.delivery === "new" && !committed.duplicate
          ? "new"
          : "duplicate",
      persisted: committed,
      turn: target.turn,
    });
  },
);

/**
 * Hands the input to the running turn through its executor, which keeps the
 * turn's in-flight work: the Node sends, interrupts and restarts nothing. A
 * retry under a command ID that has a receipt replays it and delivers
 * nothing. The receipt lookup refuses the same ID with other input.
 */
const steerNativeRequest = Effect.fn("Turn.steerNative")(function* (
  services: TurnRequestServices,
  parameters: SteerConfirmRequest["parameters"],
  target: SteerTarget,
): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
  const recorded = yield* services.database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: parameters.commandId,
    method: "turn.steer.confirm",
    requestDigest: nativeSteerDigest(parameters),
  });
  if (recorded === undefined)
    return yield* deliverAndRecordNativeSteer(services, parameters, target);
  return yield* nativeSteerResult({
    commandId: parameters.commandId,
    delivery: "duplicate",
    persisted: recorded,
    turn: target.turn,
  });
});

/**
 * Steers a running turn once a person confirmed its preview. The executor's
 * declarations pick the path, or the request fails naming the executor and the
 * capability it lacks. An executor that declares `steer` takes the input into
 * the running turn (`native`). Any other sends the new input as the next
 * turn, then interrupts the running one, so the input survives a failed
 * interrupt and no turn runs twice. A retry with the same command ID replays
 * its steps; a half-done steer finishes under its proof alone, and a retry
 * that committed everything needs none.
 */
export const steerConfirmRequest = Effect.fn("Turn.steerConfirm")(function* (
  services: TurnRequestServices,
  request: SteerConfirmRequest,
): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
  const { parameters } = request;
  const target = yield* steerTarget(services, parameters.turnId);
  if (target.path === "native")
    return yield* steerNativeRequest(services, parameters, target);
  const send = steerSend(parameters, target.turn.sessionId);
  const recorded = yield* findPersistedTurnSend(
    services.database,
    send,
    LOCAL_USER_ACTOR_ID,
  );
  if (!(yield* steerCommitted(services.database, parameters, recorded))) {
    yield* requireSteerProof(services, parameters, target.path);
    if (recorded === undefined)
      yield* requireOpenSteer(parameters, target.turn);
  }
  const sent = yield* sendTurnRequest(services, send);
  const { turn: source } = yield* interruptTurnRequest(
    services,
    steerInterrupt(parameters, sent.turn.sessionRevision),
  );
  return { ...sent, method: "turn.steer.confirm", path: target.path, source };
});
