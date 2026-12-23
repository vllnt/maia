import type {
  TurnAttachmentPolicyResult,
  TurnAttachmentReadResult,
  TurnQueueEditResult,
  TurnResult,
} from "@maiaos/protocol";
import { Effect, Result } from "effect";

import { defaultTurnAttachmentLimits } from "../../../configuration/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { turnQueueEditRequestDigest } from "../storage/index.js";

import {
  cancelQueuedTurnRequest,
  checkTurnLine,
  interruptTurnRequest,
  LOCAL_USER_ACTOR_ID,
  promoteQueuedTurnRequest,
  requireAttachmentSupport,
  requireReadableSession,
  sendTurnRequest,
  steerConfirmRequest,
  steerPreviewRequest,
  type TurnRequest,
  type TurnRequestServices,
} from "./requests/index.js";
import { waitTurns } from "./wait.js";

/** Replaces a queued turn's text once it passed the declared-command guard, as a sent turn's did (D-327). */
const editQueuedTurnRequest = Effect.fn("Turn.queueEdit")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.queue.edit" }>,
  actorId: string,
): Effect.fn.Return<TurnQueueEditResult, NodeRuntimeError> {
  const { input, turnId } = request.parameters;
  const { turn } = yield* services.database.showTurn(turnId);
  const text = yield* checkTurnLine(
    services,
    input.text,
    Effect.map(
      services.database.showSession(turn.sessionId),
      ({ session }) => session,
    ),
  );
  return yield* services.database.editTurn({
    actorId,
    // A person edits any queued turn; a Session edits the ones it queued.
    ...(actorId === LOCAL_USER_ACTOR_ID ? {} : { ownTurnsOnly: true }),
    parameters: { ...request.parameters, input: { ...input, text } },
    requestDigest: turnQueueEditRequestDigest(request.parameters),
  });
});

const showTurnRequest = Effect.fn("Turn.show")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.show" }>,
) {
  const result = yield* services.database.showTurn(request.parameters.turnId);
  yield* requireReadableSession(services, result.turn.sessionId);
  return result;
});

/** What the Session's next send may carry: the Node's limits, and whether its executor takes files at all. */
const attachmentPolicyRequest = Effect.fn("Turn.attachmentPolicy")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.attachment.policy" }>,
): Effect.fn.Return<TurnAttachmentPolicyResult, NodeRuntimeError> {
  const { sessionId } = request.parameters;
  yield* services.database.showSession(sessionId);
  const supported = yield* Effect.result(
    requireAttachmentSupport(services, sessionId),
  );
  const { maxBytes, mediaTypes } =
    services.database.turnAttachmentLimits ?? defaultTurnAttachmentLimits;
  return {
    accepted: Result.isSuccess(supported),
    maxBytes,
    mediaTypes: [...mediaTypes],
    method: "turn.attachment.policy",
    sessionId,
  };
});

/** One file a turn of the Session carried, by the digest of its bytes, so a client can show it. */
const attachmentReadRequest = Effect.fn("Turn.attachmentRead")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.attachment.read" }>,
): Effect.fn.Return<TurnAttachmentReadResult, NodeRuntimeError> {
  const { sessionId, sha256 } = request.parameters;
  yield* services.database.showSession(sessionId);
  const read = services.database.readSessionAttachment;
  if (read === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "This Node reads no turn attachments.",
      ),
    );
  const { content, record } = yield* read(sessionId, sha256);
  return {
    attachment: record,
    data: Buffer.from(content).toString("base64"),
    method: "turn.attachment.read",
    sessionId,
  };
});

/** The requests that read or change what waits in a Session's queue, as `actorId`: the operator, or a parent Session (D-151). */
type QueueRequest = Extract<
  TurnRequest,
  {
    readonly method:
      | "turn.cancel"
      | "turn.queue.edit"
      | "turn.queue.list"
      | "turn.queue.promote";
  }
>;

export const executeQueueRequest = Effect.fn("Turn.executeQueueRequest")(
  function* (
    services: TurnRequestServices,
    request: QueueRequest,
    actorId: string = LOCAL_USER_ACTOR_ID,
  ): Effect.fn.Return<TurnResult, NodeRuntimeError> {
    switch (request.method) {
      case "turn.cancel":
        return yield* cancelQueuedTurnRequest(
          services.database,
          request.parameters,
          actorId,
        );
      case "turn.queue.edit":
        return yield* editQueuedTurnRequest(services, request, actorId);
      case "turn.queue.list":
        return yield* services.database.readTurnQueue(
          request.parameters.sessionId,
        );
      case "turn.queue.promote":
        return yield* promoteQueuedTurnRequest(services, request, actorId);
    }
  },
);

export const executeTurnRequest = Effect.fn("Turn.executeRequest")(function* (
  services: TurnRequestServices,
  request: TurnRequest,
): Effect.fn.Return<TurnResult, NodeRuntimeError> {
  switch (request.method) {
    case "turn.attachment.policy":
      return yield* attachmentPolicyRequest(services, request);
    case "turn.attachment.read":
      return yield* attachmentReadRequest(services, request);
    case "turn.cancel":
    case "turn.queue.edit":
    case "turn.queue.list":
    case "turn.queue.promote":
      return yield* executeQueueRequest(services, request);
    case "turn.interrupt":
      return yield* interruptTurnRequest(services, request);
    case "turn.send":
      return yield* sendTurnRequest(services, request, LOCAL_USER_ACTOR_ID);
    case "turn.show":
      return yield* showTurnRequest(services, request);
    case "turn.steer.confirm":
      return yield* steerConfirmRequest(services, request);
    case "turn.steer.preview":
      return yield* steerPreviewRequest(services, request);
    case "turn.wait":
      return yield* waitTurns(services.database, request.parameters);
  }
});

export type { TurnRequestServices } from "./requests/index.js";
export {
  admitGoalBudget,
  type CheckedSendRequest,
  findPersistedTurnSend,
  queueCommandTurn,
  queueGoalMirrorTurn,
  queueTurnRequest,
  type ResumeForSend,
  selectSessionTurnRuntime,
  sendTurnRequest,
  wakeQueuedTurn,
  wakeSessionQueue,
} from "./requests/index.js";
