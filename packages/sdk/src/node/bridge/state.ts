import {
  type BridgeServerFrame,
  localNodeOperationErrorCodeSchema,
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
  MAX_BRIDGE_IN_FLIGHT,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Stream from "effect/Stream";

import type { LocalNodeEffectClient } from "../../client/effect.js";
import {
  MaiaClientError,
  type MaiaClientErrorCode,
  type MaiaTransport,
} from "../../request/index.js";
import type { SessionAttachRequest } from "../transport/index.js";

import { failureRemoteError } from "./frame/index.js";

export class BridgeError extends Data.TaggedError("BridgeError")<{
  readonly message: string;
  readonly reason:
    "closed" | "deadline_exceeded" | "node_unavailable" | "protocol_invalid";
}> {}

export type BridgeHello = {
  readonly status: LocalNodeStatusResult;
  /** The maia-node version that serves the bridge on the host. */
  readonly version: string;
};

export type NodeBridge = {
  /**
   * One Session's frames over this bridge, from `after` when given: the Node's
   * replay or snapshot, then live frames. Ending the stream unsubscribes;
   * a lost bridge or socket fails it with a transport failure, and the caller
   * resubscribes after its cursor.
   */
  readonly attachSession: (
    parameters: SessionAttachRequest["parameters"],
    options: { readonly messageId: string },
  ) => Stream.Stream<SessionAttachFrame, MaiaClientError>;
  /** The Node's operations as Effect values, over this bridge. */
  readonly client: LocalNodeEffectClient;
  /** True once the bridge's output ended: every later request fails. */
  readonly closed: Effect.Effect<boolean>;
  /**
   * The same operations as an external coordinator's (`maia mcp`): each
   * request carries the coordinator mark, so the Node admits the coordinator
   * tool operations alone, as on loopback.
   */
  readonly coordinator: LocalNodeEffectClient;
  /** `attachSession` as the coordinator's: the subscribe carries the coordinator mark. */
  readonly coordinatorAttachSession: NodeBridge["attachSession"];
  readonly hello: BridgeHello;
  /** The Promise transport: `createLocalNodeClient(bridge.transport)`. */
  readonly transport: MaiaTransport;
};

const BASE_CLIENT_CODES = new Set<string>([
  "cancelled",
  "correlation_mismatch",
  "invalid_request",
  "invalid_response",
  "remote_error",
  "transport_failure",
]);

export const isClientCode = (code: string): code is MaiaClientErrorCode =>
  BASE_CLIENT_CODES.has(code) ||
  localNodeOperationErrorCodeSchema.safeParse(code).success;

export const clientError = (
  frame: Extract<BridgeServerFrame, { type: "failure" }>,
): MaiaClientError => {
  const remote = failureRemoteError(frame);
  return new MaiaClientError(
    isClientCode(frame.code) ? frame.code : "transport_failure",
    frame.message,
    remote === undefined ? undefined : { remoteError: remote },
  );
};

export const outcomeUnknown = (): MaiaClientError =>
  new MaiaClientError(
    "outcome_unknown",
    "The bridged request outcome is unknown.",
  );

export type StreamQueue = Queue.Queue<
  SessionAttachFrame,
  Cause.Done | MaiaClientError
>;

export type State = {
  /** Streams their reader stopped; each keeps its ID and slot until its `end` arrives. */
  readonly cancelled: Set<string>;
  closed: boolean;
  readonly hello: Deferred.Deferred<BridgeHello, BridgeError>;
  readonly outgoing: Queue.Queue<string, Cause.Done>;
  readonly pending: Map<string, Deferred.Deferred<unknown, MaiaClientError>>;
  /** The streams the bridge has not answered yet: no item or end came for them. */
  readonly silent: Set<string>;
  /** The open streams by message ID; the bridge's `end` frame removes one. */
  readonly streams: Map<string, StreamQueue>;
};

export const protocolInvalid = (message: string) =>
  new BridgeError({ message, reason: "protocol_invalid" });

/** Maia's words for why a bridge has no Node; the frame's own `message` is the host's text and reaches no caller. */
const unavailableMessage = (
  reason: Extract<BridgeServerFrame, { type: "unavailable" }>["reason"],
): string => {
  switch (reason) {
    case "credential_unavailable":
      return "The bridge could not read the Node's local credential.";
    case "node_unavailable":
      return "No ready Maia Node answers behind the bridge.";
  }
};

export const acceptHello = (state: State, frame: BridgeServerFrame) => {
  if (frame.type === "unavailable") {
    return Deferred.fail(
      state.hello,
      new BridgeError({
        message: unavailableMessage(frame.reason),
        reason: "node_unavailable",
      }),
    );
  }
  const status =
    frame.type === "ready"
      ? localNodeStatusResultSchema.safeParse(frame.status)
      : undefined;
  return status?.success === true && frame.type === "ready"
    ? Deferred.succeed(state.hello, {
        status: status.data,
        version: frame.version,
      })
    : Deferred.fail(
        state.hello,
        protocolInvalid("The bridge greeted without a valid node.status."),
      );
};

export const notSent = (): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node bridge closed before the request was sent.",
  );

export const makeState: Effect.Effect<State> = Effect.gen(function* () {
  return {
    cancelled: new Set(),
    closed: false,
    hello: yield* Deferred.make<BridgeHello, BridgeError>(),
    outgoing: yield* Queue.bounded<string, Cause.Done>(
      MAX_BRIDGE_IN_FLIGHT * 2,
    ),
    pending: new Map(),
    silent: new Set(),
    streams: new Map(),
  };
});
