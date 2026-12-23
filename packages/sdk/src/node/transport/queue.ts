import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

import type { MaiaClientError } from "../../request/index.js";

import { observationError } from "./close.js";
import type { WebSocketLike } from "./options.js";
import type { StreamFrame } from "./socket.js";

const MAX_OBSERVATION_BUFFERED_FRAMES = 256;

export type ObservationQueue<TFrame> = Queue.Queue<
  TFrame,
  Cause.Done | MaiaClientError
>;

const failSaturatedQueue = <TFrame>(
  queue: ObservationQueue<TFrame>,
  socket: WebSocketLike,
) =>
  Queue.fail(
    queue,
    observationError("The Maia Node API observation buffer is saturated."),
  ).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        socket.close(4429);
      }),
    ),
  );

type OfferedFrame<TFrame extends StreamFrame> = {
  readonly frame: TFrame;
  readonly queue: ObservationQueue<TFrame>;
  readonly socket: WebSocketLike;
};

const handleOfferedFrame = <TFrame extends StreamFrame>(
  accepted: boolean,
  offered: OfferedFrame<TFrame>,
) => {
  if (!accepted) return failSaturatedQueue(offered.queue, offered.socket);
  return offered.frame.terminal ? Queue.end(offered.queue) : Effect.void;
};

export const offerFrame = <TFrame extends StreamFrame>(
  queue: ObservationQueue<TFrame>,
  frame: TFrame,
  socket: WebSocketLike,
): void => {
  Effect.runFork(
    Queue.offer(queue, frame).pipe(
      Effect.flatMap((accepted) =>
        handleOfferedFrame(accepted, { frame, queue, socket }),
      ),
    ),
  );
};

export const makeObservationQueue = <TFrame>() =>
  Queue.make<TFrame, Cause.Done | MaiaClientError>({
    capacity: MAX_OBSERVATION_BUFFERED_FRAMES,
    strategy: "dropping",
  });
