import type {
  Turn,
  TurnCancelParameters,
  TurnCancelResult,
  TurnQueuePromoteResult,
} from "@maiaos/protocol";
import { Effect, Result } from "effect";

import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import { requireOperatorForHostSession } from "../../../host-authority/index.js";
import {
  nativeSendCommand,
  turnCancelRequestDigest,
  turnPromoteDeliveryDigest,
  turnQueuePromoteRequestDigest,
} from "../../storage/index.js";

import { queueCheckedTurn } from "./admission.js";
import {
  checkTurnLine,
  LOCAL_USER_ACTOR_ID,
  type TurnQueueDatabase,
  type TurnRequest,
  type TurnRequestServices,
  wakeSessionQueue,
} from "./runtime/index.js";
import { interruptForNow, type NativeNowTarget, nowTarget } from "./send.js";
import { derivedInterrupt } from "./steer/index.js";

export const cancelQueuedTurnRequest = (
  database: TurnQueueDatabase,
  parameters: TurnCancelParameters,
  actorId: string = LOCAL_USER_ACTOR_ID,
): Effect.Effect<TurnCancelResult, NodeRuntimeError> =>
  database.cancelTurn({
    actorId,
    parameters,
    requestDigest: turnCancelRequestDigest(parameters),
  });

type PromoteCommand = Pick<
  Parameters<TurnQueueDatabase["promoteTurn"]>[0],
  "actorId" | "parameters" | "requestDigest"
>;

/**
 * A promote the Node has no record of, for a turn that still waits at the
 * revision its caller read. Storage answers every other promote by itself.
 */
const promoteIsOpen = Effect.fn("Turn.promoteIsOpen")(function* (
  services: TurnRequestServices,
  command: PromoteCommand,
  turn: Turn,
) {
  const { commandId, expectedRevision } = command.parameters;
  const recorded = yield* services.database.findCommand({
    actorId: command.actorId,
    commandId,
    method: "turn.queue.promote",
    requestDigest: command.requestDigest,
  });
  return (
    recorded === undefined &&
    turn.state === "queued" &&
    turn.revision === expectedRevision
  );
});

/**
 * Where a promote sends a queued turn, decided before any write: into the
 * running turn where its executor steers (`steerInto`), or ahead of it with an
 * interrupt. A turn with files never steers, as a `now` send with files never
 * does.
 */
const promoteTarget = Effect.fn("Turn.promoteTarget")(function* (
  services: TurnRequestServices,
  command: PromoteCommand,
  turn: Turn,
) {
  if (!(yield* promoteIsOpen(services, command, turn))) return {};
  const target = yield* nowTarget(
    services,
    turn.sessionId,
    turn.attachments !== undefined,
  );
  if (target === undefined) return {};
  return target.path === "native"
    ? { steerInto: target.turn.id }
    : { interruptRunning: true };
});

type PromotedText = {
  readonly actorId: string;
  readonly commandId: string;
  readonly turn: Turn;
};

/** Whether a promoted turn's text already went out under `<commandId>.now`: its receipt, or another request under that ID. */
const promotedTextSent = (services: TurnRequestServices, sent: PromotedText) =>
  services.database
    .findCommand({
      actorId: sent.actorId,
      commandId: sent.commandId,
      method: "turn.send",
      requestDigest: turnPromoteDeliveryDigest(sent.turn.id),
    })
    .pipe(
      Effect.map((found) => found !== undefined),
      Effect.catchIf(
        (error) => error.code === "storage_conflict",
        () => Effect.succeed(true),
      ),
    );

/**
 * Steers the running turn with a promoted turn's text and records the receipt
 * that marks it sent. A steer that may have landed (`outcome_unknown`) fails;
 * any other refusal answers `false`, and nothing went in.
 */
const steerPromotedText = Effect.fn("Turn.steerPromoted")(function* (
  services: TurnRequestServices,
  sent: PromotedText,
  target: NativeNowTarget,
) {
  const { actorId, commandId, turn } = sent;
  const steered = yield* Effect.result(
    target.executor.steerRunningTurn({
      commandId,
      message: turn.input.text,
      runtimeTurnId: target.runtimeTurnId,
      sessionId: turn.sessionId,
    }),
  );
  if (Result.isFailure(steered))
    return steered.failure.code === "outcome_unknown"
      ? yield* Effect.fail(steered.failure)
      : false;
  const requestDigest = turnPromoteDeliveryDigest(turn.id);
  const { sessionId } = turn;
  yield* services.database.commit(
    nativeSendCommand(
      { actorId, commandId, requestDigest, sessionId, turnId: target.turn.id },
      target.turn,
    ),
  );
  return true;
});

/** A promoted turn's text as a `now` send at the Session's current revision. */
const promotedNowSend = Effect.fn("Turn.promotedNowSend")(function* (
  services: TurnRequestServices,
  { commandId, turn }: PromotedText,
) {
  const { session } = yield* services.database.showSession(turn.sessionId);
  const text = yield* checkTurnLine(
    services,
    turn.input.text,
    Effect.succeed(session),
  );
  return {
    method: "turn.send",
    parameters: {
      commandId,
      delivery: "now",
      expectedRevision: session.revision,
      input: { ...turn.input, text },
      sessionId: turn.sessionId,
    },
  } as const;
});

/** Puts a promoted turn's text first in the queue as a new `now` turn, and interrupts the turn that runs, if one does. */
const queuePromotedText = Effect.fn("Turn.queuePromoted")(function* (
  services: TurnRequestServices,
  sent: PromotedText,
  interruptRunning: boolean,
) {
  const { actorId, commandId } = sent;
  const queued = yield* queueCheckedTurn(
    services,
    yield* promotedNowSend(services, sent),
    { actorId, interruptRunning },
  );
  if (queued.path === "interrupt-restart" && queued.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(
        commandId,
        queued.turn.sessionRevision,
        queued.sourceTurnId,
      ),
    );
});

/**
 * Hands a promoted turn's text to the running turn under the command ID
 * `<commandId>.now`, once. The storage already took the turn out of the
 * queue, so nothing else delivers it. Its receipt marks the delivery, and a
 * retry that finds one delivers nothing. Where the running turn refuses the
 * text, it goes first in the queue as a `now` send does.
 */
const deliverPromotedText = Effect.fn("Turn.deliverPromoted")(function* (
  services: TurnRequestServices,
  promoted: PromotedText,
) {
  const sent = { ...promoted, commandId: `${promoted.commandId}.now` };
  if (yield* promotedTextSent(services, sent)) return;
  const target = yield* nowTarget(services, sent.turn.sessionId, false);
  if (
    target?.path === "native" &&
    (yield* steerPromotedText(services, sent, target))
  )
    return;
  yield* queuePromotedText(services, sent, target !== undefined);
});

/** What a promote does once storage answered: deliver a steered turn's text, wake an idle Session, interrupt the turn that runs. */
const finishPromote = Effect.fn("Turn.finishPromote")(function* (
  services: TurnRequestServices,
  promoted: PromotedText,
  stored: Effect.Success<ReturnType<TurnQueueDatabase["promoteTurn"]>>,
) {
  const { interruptAt, result } = stored;
  const { sessionId } = promoted.turn;
  if (result.path === "native" && result.outcome === "promoted")
    yield* deliverPromotedText(services, promoted);
  if (result.turn.state === "queued")
    yield* wakeSessionQueue(services, sessionId);
  if (interruptAt !== undefined && result.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(promoted.commandId, interruptAt, result.sourceTurnId),
    );
});

/**
 * Delivers one queued turn now, or reports that a dispatch got there first.
 * Where the running turn's executor steers, the turn leaves the queue and its
 * text goes into that turn (`native`). Otherwise the turn goes first in the
 * queue under the write lock, the Node wakes the Session so an idle one starts
 * it at once, and the Node interrupts the turn that runs
 * (`interrupt-restart`). A retry with the same command ID replays the receipt
 * and finishes a delivery or an interrupt left half done.
 */
export const promoteQueuedTurnRequest = Effect.fn("Turn.queuePromote")(
  function* (
    services: TurnRequestServices,
    request: Extract<TurnRequest, { readonly method: "turn.queue.promote" }>,
    actorId: string,
  ): Effect.fn.Return<TurnQueuePromoteResult, NodeRuntimeError> {
    const { parameters } = request;
    const command = {
      actorId,
      parameters,
      requestDigest: turnQueuePromoteRequestDigest(parameters),
    };
    const { turn } = yield* services.database.showTurn(parameters.turnId);
    yield* requireOperatorForHostSession(
      services.database,
      turn.sessionId,
      actorId,
    );
    const target = yield* promoteTarget(services, command, turn);
    const stored = yield* services.database.promoteTurn({
      ...command,
      ...target,
    });
    yield* finishPromote(
      services,
      { actorId, commandId: parameters.commandId, turn },
      stored,
    );
    return stored.result;
  },
);
