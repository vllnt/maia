import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import { Clock, Effect, Fiber } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  withObservationWriteIdle,
  writeNodeApiObservationControl,
} from "./write.js";

/** Monotonic, so a wall-clock step cannot stretch or skip a heartbeat. */
export const monotonicMillis = Clock.monotonicTimeNanos.pipe(
  Effect.map((nanos) => Number(nanos / 1_000_000n)),
);

export const heartbeatDeadline = monotonicMillis.pipe(
  Effect.map((now) => now + NODE_API_OBSERVATION_HEARTBEAT_MS),
);

/** Shared by every stream the observation socket serves. */
export const websocketClosed = (socket: NodeWS.WebSocket): boolean =>
  socket.readyState !== NodeWS.WebSocket.OPEN;

export const closeSocket = (
  socket: NodeWS.WebSocket,
  code: number,
  reason: string,
): Effect.Effect<void> =>
  socket.readyState === NodeWS.WebSocket.CLOSED
    ? Effect.void
    : Effect.callback((resume) => {
        const onClose = (): void => {
          socket.off("close", onClose);
          resume(Effect.void);
        };
        socket.once("close", onClose);
        if (socket.readyState === NodeWS.WebSocket.OPEN) {
          socket.close(code, reason);
        }
        return Effect.sync(() => socket.off("close", onClose));
      }).pipe(
        Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () =>
            Effect.sync(() => {
              socket.terminate();
            }),
        }),
      );

const sendPing = (
  socket: NodeWS.WebSocket,
  missed: number,
): Effect.Effect<void, NodeRuntimeError> => {
  // Shutdown owns the close-handshake deadline; do not force it through a ping.
  if (websocketClosed(socket)) return Effect.never;
  return missed > NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS
    ? Effect.fail(
        makeNodeRuntimeError(
          "deadline_exceeded",
          "The Node API observation peer missed its heartbeat deadline.",
          true,
        ),
      )
    : writeNodeApiObservationControl(socket, {
        kind: "ping",
        payload: new Uint8Array(0),
      });
};

/** Pings the peer every heartbeat and fails after its allowed missed pongs. */
export const heartbeatGuard = (
  socket: NodeWS.WebSocket,
): Effect.Effect<never, NodeRuntimeError> => {
  let missed = 0;
  const onPong = (): void => {
    missed = 0;
  };
  socket.on("pong", onPong);
  return Effect.forever(
    Effect.sleep(NODE_API_OBSERVATION_HEARTBEAT_MS).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          // Count before native send so a pong during the write resets the count.
          missed += 1;
          return sendPing(socket, missed);
        }),
      ),
    ),
  ).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        socket.off("pong", onPong);
      }),
    ),
  );
};

/** Stops `observe` between frame writes on `sessionEnded`, then awaits the `4403` close handshake. */
export const closeWhenSessionEnds = (
  observe: Effect.Effect<void>,
  socket: NodeWS.WebSocket,
  sessionEnded: Effect.Effect<void> | undefined,
): Effect.Effect<void> =>
  sessionEnded === undefined
    ? observe
    : Effect.scoped(
        Effect.gen(function* () {
          const writer = yield* Effect.forkScoped(observe);
          const ended = yield* Effect.raceFirst(
            Effect.as(Fiber.join(writer), false),
            Effect.as(sessionEnded, true),
          );
          if (!ended) return;
          yield* withObservationWriteIdle(socket, Fiber.interrupt(writer));
          yield* closeSocket(
            socket,
            NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
            "policy_revoked",
          );
        }),
      );
