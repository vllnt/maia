import type { TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import { requireOperatorForHostSession } from "../../../host-authority/index.js";
import {
  nativeSendCommand,
  turnSendRequestDigest,
} from "../../storage/index.js";

import {
  decodePersistedTurnSend,
  findPersistedTurnSend,
  queueCheckedTurn,
} from "./admission.js";
import { interruptTurnRequest } from "./interrupt.js";
import {
  type CheckedSendRequest,
  checkTurnLine,
  type InterruptRequest,
  LOCAL_USER_ACTOR_ID,
  type Sender,
  type SendRequest,
  type TurnRequestServices,
} from "./runtime/index.js";
import {
  derivedInterrupt,
  liveRuntimeTurnId,
  requireSteerRevision,
  steerExecutor,
} from "./steer/index.js";

/**
 * Sends a turn as `actorId`: the operator, or a parent Session steering its
 * child (D-151). `delivery: "now"` reaches the running turn; any other send
 * queues behind it (D-437).
 */
export const sendTurnRequest = Effect.fn("Turn.send")(function* (
  services: TurnRequestServices,
  request: SendRequest,
  actor:
    Pick<Sender, "actorId" | "usageLimitTurnId"> | string = LOCAL_USER_ACTOR_ID,
): Effect.fn.Return<TurnSendResult, NodeRuntimeError> {
  const sender = typeof actor === "string" ? { actorId: actor } : actor;
  const { delivery, input, sessionId } = request.parameters;
  const text = yield* checkTurnLine(
    services,
    input.text,
    Effect.map(
      services.database.showSession(sessionId),
      ({ session }) => session,
    ),
  );
  const checked = {
    ...request,
    parameters: { ...request.parameters, input: { ...input, text } },
  };
  return delivery === "now"
    ? yield* sendNowRequest(services, checked, sender.actorId)
    : yield* queueCheckedTurn(services, checked, {
        ...sender,
        interruptRunning: false,
      });
});

/**
 * How a message reaches the Session's running turn now, read before any
 * write. With no running turn there is no path: the message goes first in
 * the queue and starts at once. An executor that declares `steer` hands text
 * to the turn it holds live (`native`). Files, and any other executor, take
 * the interrupt (`interrupt-restart`). An executor that can do neither
 * refuses, naming the capability it lacks, and the Node writes nothing. A
 * running turn its executor no longer holds takes no input, so the message
 * waits first in the queue behind it.
 */
export const nowTarget = Effect.fn("Turn.nowTarget")(function* (
  services: TurnRequestServices,
  sessionId: string,
  carriesFiles: boolean,
) {
  const { activeTurn } = yield* services.database.readTurnQueue(sessionId);
  if (activeTurn?.state !== "running") return;
  const { session } = yield* services.database.showSession(sessionId);
  const { path, runtime } = yield* steerExecutor(services, session);
  if (path !== "native" || carriesFiles)
    return { path: "interrupt-restart" } as const;
  const { turn } = yield* services.database.showTurn(activeTurn.id);
  const executor = yield* runtime;
  const live = yield* Effect.option(liveRuntimeTurnId(executor, turn));
  if (Option.isNone(live)) return;
  return { executor, path, runtimeTurnId: live.value, session, turn } as const;
});

export type NativeNowTarget = Extract<
  Effect.Success<ReturnType<typeof nowTarget>>,
  { readonly path: "native" }
>;

/**
 * Interrupts the running turn a `now` delivery named. The message already
 * stands first in the queue, so a turn that ended by itself before the
 * interrupt landed leaves nothing to interrupt and the delivery holds.
 */
export const interruptForNow = Effect.fn("Turn.interruptForNow")(function* (
  services: TurnRequestServices,
  request: InterruptRequest,
) {
  yield* interruptTurnRequest(services, request).pipe(
    Effect.catch((error) =>
      services.database
        .showTurn(request.parameters.turnId)
        .pipe(
          Effect.flatMap(({ turn }) =>
            turn.state === "running" ? Effect.fail(error) : Effect.void,
          ),
        ),
    ),
  );
});

/** A person's pause on the Session or one above it refuses an agent's new work, a steer included (D-364). */
const requireUnpaused = (
  services: TurnRequestServices,
  actorId: string,
  sessionId: string,
) =>
  services.database.requirePersonWhilePaused?.({ actorId, sessionId }) ??
  Effect.void;

/**
 * Hands a `delivery: "now"` send to the running turn through its executor and
 * records the send's receipt. The send makes no turn: its result names the
 * running one. A person's pause on the Session or one above it refuses an
 * agent's steer before the executor sees it, as it refuses the agent's turn
 * (D-364). The executor remembers the command IDs the live turn took, so a
 * retry after a failed commit reaches it again and delivers nothing twice.
 */
const steerNowRequest = Effect.fn("Turn.steerNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  sender: { readonly actorId: string; readonly target: NativeNowTarget },
) {
  const { commandId, input } = request.parameters;
  const { executor, runtimeTurnId, session, turn } = sender.target;
  yield* requireSteerRevision(session, request.parameters);
  yield* requireUnpaused(services, sender.actorId, session.id);
  yield* executor.steerRunningTurn({
    commandId,
    message: input.text,
    runtimeTurnId,
    sessionId: session.id,
  });
  const committed = yield* services.database.commit(
    nativeSendCommand(
      {
        actorId: sender.actorId,
        commandId,
        requestDigest: turnSendRequestDigest(request.parameters),
        sessionId: session.id,
        turnId: turn.id,
      },
      turn,
    ),
  );
  return yield* decodePersistedTurnSend(commandId, committed);
});

/** Delivers a new `now` send on the path the Session's state names: into the running turn, or first in the queue. */
const deliverNow = Effect.fn("Turn.deliverNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
) {
  const { attachments, sessionId } = request.parameters;
  const target = yield* nowTarget(
    services,
    sessionId,
    attachments !== undefined,
  );
  return target?.path === "native"
    ? yield* steerNowRequest(services, request, { actorId, target })
    : yield* queueCheckedTurn(services, request, {
        actorId,
        interruptRunning: target !== undefined,
      });
});

/**
 * Sends a message that reaches its Session now (D-437), under one receipt and
 * without a preview (D-357). The Node picks the path. With no turn running the
 * message goes first in the queue and starts at once. A running turn takes
 * the text where its executor steers. Otherwise the message goes first in the
 * queue and the Node interrupts the running turn, so the message survives a
 * failed interrupt and no turn runs twice. A retry with the same command ID
 * replays the receipt and finishes an interrupt left half done.
 */
const sendNowRequest = Effect.fn("Turn.sendNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): Effect.fn.Return<TurnSendResult, NodeRuntimeError> {
  const { commandId, sessionId } = request.parameters;
  yield* requireOperatorForHostSession(services.database, sessionId, actorId);
  const sent =
    (yield* findPersistedTurnSend(services.database, request, actorId)) ??
    (yield* deliverNow(services, request, actorId));
  if (sent.path === "interrupt-restart" && sent.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(commandId, sent.turn.sessionRevision, sent.sourceTurnId),
    );
  return sent;
});
