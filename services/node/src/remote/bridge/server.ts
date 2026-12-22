import {
  BRIDGE_PROTOCOL,
  type BridgeServerFrame,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  MAX_BRIDGE_STREAMS,
} from "@maiaos/protocol";
import { encodeFrame, splitFrameLines } from "@maiaos/sdk/node/effect";
import {
  type Cause,
  Effect,
  Fiber,
  FiberSet,
  Logger,
  Queue,
  Semaphore,
  Stdio,
  Stream,
} from "effect";

import {
  BRIDGE_EXIT_UNAVAILABLE,
  type BridgeBackend,
  type BridgeServerOptions,
  connect,
  type Connected,
  exitFor,
  handleLine,
  type Output,
  type Session,
  shutdown,
  SHUTDOWN_DRAIN,
} from "./relay.js";
import { monotonicMillis } from "./streams.js";
export {
  BRIDGE_EXIT_PROTOCOL,
  BRIDGE_EXIT_UNAVAILABLE,
  type BridgeBackend,
  type BridgeServerOptions,
  type Output,
} from "./relay.js";

/** Serves frames from standard input until it ends, then stops the streams and drains the requests. */
export const serveRequests = (
  stdio: Stdio.Stdio,
  output: Output,
  backend: BridgeBackend,
) =>
  Effect.gen(function* () {
    const session: Session = {
      attach: backend.attach,
      coordinator: backend.coordinator,
      fibers: yield* FiberSet.make<unknown, never>(),
      output: output.queue,
      permits: yield* Semaphore.make(MAX_BRIDGE_IN_FLIGHT),
      progress: output,
      refusals: yield* Semaphore.make(MAX_BRIDGE_STREAMS),
      streams: new Map(),
      transport: backend.transport,
    };
    const code = yield* stdio.stdin.pipe(
      splitFrameLines(MAX_BRIDGE_FRAME_BYTES),
      Stream.runForEach((lines) =>
        Effect.forEach(lines, handleLine(session), { discard: true }),
      ),
      Effect.as(0),
      Effect.catch(exitFor),
    );
    yield* shutdown(session);
    return code;
  });

const readyFrame = (
  connected: Connected,
  version: string,
): BridgeServerFrame => ({
  protocol: BRIDGE_PROTOCOL,
  status: { ...connected.status },
  type: "ready",
  version,
});

const greetAndServe = (
  stdio: Stdio.Stdio,
  output: Output,
  options: BridgeServerOptions,
) =>
  Effect.result(connect(options)).pipe(
    Effect.flatMap((outcome) =>
      outcome._tag === "Failure"
        ? Queue.offer(output.queue, encodeFrame(outcome.failure)).pipe(
            Effect.as(BRIDGE_EXIT_UNAVAILABLE),
          )
        : Queue.offer(
            output.queue,
            encodeFrame(readyFrame(outcome.success, options.version)),
          ).pipe(Effect.andThen(serveRequests(stdio, output, outcome.success))),
    ),
  );

const markProgress = (output: Output) =>
  Effect.flatMap(monotonicMillis, (now) =>
    Effect.sync(() => {
      output.at = now;
    }),
  );

/**
 * Writes the frames to standard output one at a time. A frame counts as
 * finished when the writer asks for the next one, and as begun when it takes
 * it, so a wait for room can tell a slow reader from a stopped one.
 */
export const writeFrames = (stdio: Stdio.Stdio, output: Output) =>
  Stream.fromEffectRepeat(
    markProgress(output).pipe(
      Effect.andThen(Queue.take(output.queue)),
      Effect.tap(() => markProgress(output)),
    ),
  ).pipe(
    Stream.run(stdio.stdout({ endOnDone: false })),
    Effect.ignore,
    Effect.ensuring(Queue.shutdown(output.queue)),
  );

/**
 * `maia-node bridge`: serves the Node API over standard input and output for
 * one SSH session. Standard output carries frames and nothing else: every
 * log line, from the bridge or the SDK it runs, goes to standard error. End
 * of input stops the streams, drains in-flight requests and exits 0.
 */
export const serveBridge = (
  options: BridgeServerOptions,
): Effect.Effect<number, never, Stdio.Stdio> =>
  Effect.scoped(
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const output: Output = {
        at: yield* monotonicMillis,
        queue: yield* Queue.bounded<string, Cause.Done>(
          MAX_BRIDGE_IN_FLIGHT * 2,
        ),
      };
      const writer = yield* writeFrames(stdio, output).pipe(Effect.forkScoped);
      const code = yield* greetAndServe(stdio, output, options);
      yield* Queue.end(output.queue);
      yield* Fiber.join(writer).pipe(
        Effect.timeout(SHUTDOWN_DRAIN),
        Effect.ignore,
      );
      return code;
    }),
  ).pipe(Effect.provideService(Logger.LogToStderr, true));
