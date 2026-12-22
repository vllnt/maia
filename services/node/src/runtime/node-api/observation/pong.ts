import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import { Clock, Deferred, Effect, Metric, Queue } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  MAX_NODE_API_CONTROL_PAYLOAD_BYTES,
  type NodeApiObservationControlSocket,
  writeNodeApiObservationControl,
} from "./events-watch/index.js";

export const MAX_NODE_API_PENDING_PONGS = 8;
type PongSocket = NodeApiObservationControlSocket & {
  readonly on: (event: "ping", listener: (data: Buffer) => void) => unknown;
  readonly removeListener: (
    event: "ping",
    listener: (data: Buffer) => void,
  ) => unknown;
};
type PendingPong = { readonly enqueuedAt: bigint; readonly payload: Buffer };

const makePongState = Effect.gen(function* () {
  const queue = yield* Effect.acquireRelease(
    Queue.make<PendingPong>({
      capacity: MAX_NODE_API_PENDING_PONGS,
      strategy: "dropping",
    }),
    Queue.shutdown,
  );
  return {
    admission: Metric.frequency("maia_node_observation_pong_admission_total", {
      preregisteredWords: ["accepted", "overflow", "invalid"],
    }),
    clock: yield* Clock.Clock,
    context: yield* Effect.context(),
    depth: Metric.histogram("maia_node_observation_pong_queue_depth", {
      boundaries: [0, 1, 4, MAX_NODE_API_PENDING_PONGS],
    }),
    queue,
    rejected: yield* Deferred.make<never, NodeRuntimeError>(),
  };
});
type PongState = Effect.Success<typeof makePongState>;

const rejectPing = (
  state: PongState,
  socket: PongSocket,
  valid: boolean,
): void => {
  Deferred.doneUnsafe(
    state.rejected,
    Effect.fail(
      makeNodeRuntimeError(
        valid ? "saturated" : "frame_too_large",
        "The Node API observation pong admission failed.",
        true,
      ),
    ),
  );
  socket.terminate();
};

// Native ping callbacks must never fork one fiber per incoming control frame.
const pingReceiver =
  (state: PongState, socket: PongSocket) =>
  (data: Buffer): void => {
    if (socket.readyState !== NodeWS.WebSocket.OPEN) return;
    const valid = data.byteLength <= MAX_NODE_API_CONTROL_PAYLOAD_BYTES;
    const accepted =
      valid &&
      Queue.offerUnsafe(state.queue, {
        enqueuedAt: state.clock.monotonicTimeNanosUnsafe(),
        payload: Buffer.from(data),
      });
    const failure = valid ? "overflow" : "invalid";
    state.admission.updateUnsafe(
      accepted ? "accepted" : failure,
      state.context,
    );
    state.depth.updateUnsafe(Queue.sizeUnsafe(state.queue), state.context);
    if (!accepted) rejectPing(state, socket, valid);
  };

const sendPong = (state: PongState, socket: PongSocket, pending: PendingPong) =>
  Effect.gen(function* () {
    yield* Metric.update(
      Metric.histogram("maia_node_observation_pong_queue_wait_ms", {
        boundaries: [0, 1, 10, 100, 1000, 5000],
      }),
      Number((yield* state.clock.monotonicTimeNanos) - pending.enqueuedAt) /
        1_000_000,
    );
    yield* writeNodeApiObservationControl(socket, {
      kind: "pong",
      payload: pending.payload,
    });
  });

export const serveNodeApiObservationPongs = Effect.fn(
  "NodeApiObservation.pongs",
)(function* (socket: PongSocket) {
  const state = yield* makePongState;
  const onPing = pingReceiver(state, socket);
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      socket.on("ping", onPing);
    }),
    () =>
      Effect.sync(() => {
        socket.removeListener("ping", onPing);
      }),
  );
  yield* Effect.raceFirst(
    Deferred.await(state.rejected),
    Effect.forever(
      Queue.take(state.queue).pipe(
        Effect.flatMap((pending) => sendPong(state, socket, pending)),
      ),
    ),
  );
});
