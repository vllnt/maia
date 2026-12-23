import { Buffer } from "node:buffer";

import {
  type BridgeClientFrame,
  bridgeClientFrameSchema,
  type BridgeRequestFrame,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

import {
  type LocalNodeEffectClient,
  makeLocalNodeEffectClient,
} from "../../client/effect.js";
import { makeLocalNodeEffectRequester } from "../../request/effect.js";
import { MaiaClientError, type MaiaTransport } from "../../request/index.js";
import { bridgeDeadlineMs } from "../deadlines/index.js";

import { encodeFrame } from "./frame/index.js";
import { notSent, outcomeUnknown, type State } from "./state.js";

const admissionFailure = (
  state: State,
  messageId: string,
): MaiaClientError | undefined => {
  if (state.closed) {
    return new MaiaClientError(
      "transport_failure",
      "The Maia Node bridge is closed.",
    );
  }
  if (state.pending.has(messageId)) {
    return new MaiaClientError(
      "invalid_request",
      "A bridged request with this message ID is already in flight.",
    );
  }
  return state.pending.size >= MAX_BRIDGE_IN_FLIGHT
    ? new MaiaClientError(
        "saturated",
        "The Maia Node bridge reached its concurrency limit.",
      )
    : undefined;
};

/**
 * The frame as a line, checked as the bridge checks it: the same schema and
 * line limit. A frame the bridge would refuse makes it exit, so it never leaves.
 */
export const outgoingLine = (
  frame: BridgeClientFrame,
): MaiaClientError | string => {
  const line = encodeFrame(frame);
  return bridgeClientFrameSchema.safeParse(frame).success &&
    Buffer.byteLength(line) - 1 <= MAX_BRIDGE_FRAME_BYTES
    ? line
    : new MaiaClientError(
        "invalid_request",
        "The bridged frame is invalid or too large, so it was not sent.",
      );
};

/**
 * A request the closed output queue refused never left this process, so it
 * fails as a transport failure; once sent, a lost answer is `outcome_unknown`.
 */
const dispatch = (
  state: State,
  envelope: ProtocolRequestEnvelope<unknown>,
  principal: BridgeRequestFrame["principal"],
): Effect.Effect<unknown, MaiaClientError> =>
  Effect.gen(function* () {
    const line = outgoingLine({
      envelope: { ...envelope },
      ...(principal === undefined ? {} : { principal }),
      type: "request",
    });
    if (line instanceof MaiaClientError) return yield* Effect.fail(line);
    const deferred = yield* Deferred.make<unknown, MaiaClientError>();
    state.pending.set(envelope.messageId, deferred);
    const sent = yield* Queue.offer(state.outgoing, line);
    return sent
      ? yield* Deferred.await(deferred)
      : yield* Effect.fail(notSent());
  }).pipe(
    Effect.timeoutOrElse({
      duration: bridgeDeadlineMs(envelope),
      orElse: () => Effect.fail(outcomeUnknown()),
    }),
    Effect.ensuring(
      Effect.sync(() => state.pending.delete(envelope.messageId)),
    ),
  );

const request = (
  state: State,
  envelope: ProtocolRequestEnvelope<unknown>,
  principal?: BridgeRequestFrame["principal"],
): Effect.Effect<unknown, MaiaClientError> =>
  Effect.suspend(() => {
    const refused = admissionFailure(state, envelope.messageId);
    return refused === undefined
      ? dispatch(state, envelope, principal)
      : Effect.fail(refused);
  });

export const clientOver = (
  state: State,
  principal?: BridgeRequestFrame["principal"],
): LocalNodeEffectClient =>
  makeLocalNodeEffectClient(
    makeLocalNodeEffectRequester({
      request: (envelope) => request(state, envelope, principal),
    }),
  );

/** The SDK's Promise facade over the bridge; an abort signal cancels the wait. */
export const transportFor = (state: State): MaiaTransport => ({
  request: (envelope, requestOptions) =>
    Effect.runPromise(request(state, envelope), {
      ...(requestOptions?.signal === undefined
        ? {}
        : { signal: requestOptions.signal }),
    }),
});
