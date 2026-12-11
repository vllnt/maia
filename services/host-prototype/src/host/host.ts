import {
  type Cause,
  Clock,
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Ref,
  type Scope,
  Stdio,
  Stream,
} from "effect";
import * as Crypto from "effect/Crypto";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import {
  concatBytes,
  decodeLaunch,
  encodeExit,
  encodeFailed,
  encodeFrame,
  encodePrepared,
  encodeStarted,
  type Frame,
  FrameError,
  type Launch,
  messageType,
  nonceBytes,
  preparedReceiptDomain,
  splitFrames,
} from "../frame/index.js";

/** The largest data chunk the prototype sends: the legacy 16 KiB bound. */
const dataChunkBytes = 16 * 1024;

type Channel = {
  readonly frames: Stream.Stream<Frame, FrameError>;
  readonly send: (frame: Frame) => Effect.Effect<void>;
};

/**
 * Whole frames from a byte stream; a bad header, or a partial frame left when
 * the stream ends, fails the stream.
 */
export const frameStream = (
  input: Stream.Stream<Uint8Array, unknown>,
): Stream.Stream<Frame, FrameError> =>
  input.pipe(
    Stream.orDie,
    Stream.mapAccum<Uint8Array, Uint8Array, Frame | FrameError>(
      () => new Uint8Array(0),
      (rest, chunk) => {
        const split = splitFrames(concatBytes(rest, chunk));
        return split.ok
          ? [split.rest, split.frames]
          : [new Uint8Array(0), [split.error]];
      },
      {
        onHalt: (rest) =>
          rest.byteLength > 0
            ? [new FrameError({ reason: "frameInvalid" })]
            : [],
      },
    ),
    Stream.mapEffect((item) =>
      item instanceof FrameError ? Effect.fail(item) : Effect.succeed(item),
    ),
  );

/** The control connection to the Node: whole frames in, frames out. */
export class ControlChannel extends Context.Service<ControlChannel, Channel>()(
  "@maiaos/host-prototype/host/ControlChannel",
) {
  /**
   * Frames over standard input and output, written by one fiber in order.
   * Closing the layer ends the queue and waits for the writer, so a last
   * FAILED frame reaches the Node before the host exits.
   */
  static readonly layerStdio = Layer.effect(
    ControlChannel,
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const outbound = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const writer = yield* Stream.fromQueue(outbound).pipe(
        Stream.run(stdio.stdout()),
        Effect.ignore,
        Effect.forkScoped,
      );
      yield* Effect.addFinalizer(() =>
        Queue.end(outbound).pipe(Effect.andThen(Fiber.await(writer))),
      );
      return ControlChannel.of({
        frames: frameStream(stdio.stdin),
        send: (frame) =>
          Queue.offer(outbound, encodeFrame(frame)).pipe(Effect.asVoid),
      });
    }),
  );
}

type HostState =
  | {
      readonly handle: Option.Option<ChildProcessHandle>;
      readonly phase: "running";
    }
  | {
      readonly launch: Launch;
      readonly nonce: Uint8Array;
      readonly phase: "prepared";
    }
  | { readonly phase: "idle" };

type HostContext = {
  readonly channel: Channel;
  readonly crypto: Crypto.Crypto;
  readonly spawner: ChildProcessSpawner["Service"];
  readonly state: Ref.Ref<HostState>;
};

const chunks = (bytes: Uint8Array): readonly Uint8Array[] =>
  Array.from(
    { length: Math.ceil(bytes.byteLength / dataChunkBytes) },
    (_, index) =>
      bytes.subarray(index * dataChunkBytes, (index + 1) * dataChunkBytes),
  );

const forward = (
  { channel }: HostContext,
  { nonce, type }: { readonly nonce: Uint8Array; readonly type: number },
  output: Stream.Stream<Uint8Array, unknown>,
) =>
  output.pipe(
    Stream.runForEach((bytes) =>
      Effect.forEach(
        chunks(bytes),
        (payload) => channel.send({ nonce, payload, type }),
        { discard: true },
      ),
    ),
  );

const spawn = ({ spawner }: HostContext, launch: Launch) =>
  spawner.spawn(
    ChildProcess.make(launch.executable, [...launch.arguments_], {
      cwd: launch.workingDirectory,
      env: Object.fromEntries(launch.environment),
      extendEnv: false,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    }),
  );

const reportFailure =
  ({ channel }: HostContext, nonce: Uint8Array) =>
  (error: unknown) =>
    channel.send({
      nonce,
      payload: encodeFailed("run", "internal", String(error)),
      type: messageType.failed,
    });

/** Runs the launched program to its exit; closing the host's scope ends it. */
const run = (context: HostContext, nonce: Uint8Array, launch: Launch) =>
  Effect.gen(function* () {
    const { channel, state } = context;
    const handle = yield* spawn(context, launch);
    yield* Ref.set(state, { handle: Option.some(handle), phase: "running" });
    const started = encodeStarted(yield* Clock.currentTimeNanos);
    yield* channel.send({ nonce, payload: started, type: messageType.started });
    yield* Effect.all(
      [
        forward(
          context,
          { nonce, type: messageType.stdoutData },
          handle.stdout,
        ),
        forward(
          context,
          { nonce, type: messageType.stderrData },
          handle.stderr,
        ),
      ],
      { concurrency: "unbounded", discard: true },
    );
    const payload = encodeExit(Number(yield* handle.exitCode));
    yield* channel.send({ nonce, payload, type: messageType.exit });
  }).pipe(Effect.scoped, Effect.catch(reportFailure(context, nonce)));

const decode = (payload: Uint8Array) =>
  Effect.try({
    catch: (error) =>
      error instanceof FrameError
        ? error
        : new FrameError({ reason: "messageInvalid" }),
    try: () => decodeLaunch(payload),
  });

const prepare = ({ channel, crypto, state }: HostContext, frame: Frame) =>
  Effect.gen(function* () {
    const launch = yield* decode(frame.payload);
    const receipt = yield* Effect.orDie(
      crypto.digest(
        "SHA-256",
        concatBytes(
          concatBytes(preparedReceiptDomain, frame.nonce),
          frame.payload,
        ),
      ),
    );
    yield* Ref.set(state, { launch, nonce: frame.nonce, phase: "prepared" });
    yield* channel.send({
      nonce: frame.nonce,
      payload: encodePrepared(launch, receipt),
      type: messageType.prepared,
    });
  });

const terminate = (handle: Option.Option<ChildProcessHandle>) =>
  Option.match(handle, {
    onNone: () => Effect.void,
    onSome: (process) => process.kill().pipe(Effect.ignore),
  });

/** One frame against the state; a frame out of order fails the connection. */
const handleFrame = (
  context: HostContext,
  frame: Frame,
): Effect.Effect<void, FrameError, Scope.Scope> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(context.state);
    if (current.phase === "idle" && frame.type === messageType.launch)
      return yield* prepare(context, frame);
    if (current.phase === "prepared" && frame.type === messageType.start) {
      yield* Ref.set(context.state, {
        handle: Option.none(),
        phase: "running",
      });
      yield* Effect.forkScoped(run(context, current.nonce, current.launch));
      return;
    }
    if (current.phase === "running" && frame.type === messageType.terminate)
      return yield* terminate(current.handle);
    return yield* new FrameError({ reason: "messageInvalid" });
  });

/**
 * Serves the connection until the Node closes it, or until it breaks the
 * protocol: then the host sends FAILED and fails with the error.
 */
const serve = (context: HostContext): Effect.Effect<void, FrameError> =>
  context.channel.frames.pipe(
    Stream.runForEach((frame) => handleFrame(context, frame)),
    Effect.catch((error: FrameError) =>
      context.channel
        .send({
          nonce: new Uint8Array(nonceBytes),
          payload: encodeFailed("protocol", error.reason, error.reason),
          type: messageType.failed,
        })
        .pipe(Effect.andThen(Effect.fail(error))),
    ),
    Effect.scoped,
  );

const makeHost = Effect.gen(function* () {
  const context: HostContext = {
    channel: yield* ControlChannel,
    crypto: yield* Crypto.Crypto,
    spawner: yield* ChildProcessSpawner,
    state: yield* Ref.make<HostState>({ phase: "idle" }),
  };
  return { serve: serve(context) } as const;
});

/** The host: one launched program over the process-host ABI. */
export class Host extends Context.Service<
  Host,
  { readonly serve: Effect.Effect<void, FrameError> }
>()("@maiaos/host-prototype/host/Host") {
  static readonly layer = Layer.effect(
    Host,
    makeHost.pipe(Effect.map(Host.of)),
  );
}
