#!/usr/bin/env node

import { Effect, FiberSet, Stream } from "effect";

import {
  makeWorkerInputFramer,
  makeWorkerOperationChannel,
  WorkerChannelError,
  WorkerLineOutput,
  workerLineOutputLayer,
} from "./operation-channel.js";
import {
  encodeManagedPiWorkerEvent,
  parseManagedPiWorkerCommand,
} from "./protocol.js";
import { ManagedPiWorker } from "./worker.js";

/**
 * A reader that goes away breaks the output pipe. Node reports that to the
 * write's callback, which fails the write `write_failed`, and as an `error`
 * event on stdout, which with no listener crashes the worker. The listener
 * marks the output broken, so every later write fails `write_failed` too.
 */
const outputState = { broken: false };
process.stdout.on("error", () => {
  outputState.broken = true;
});

const output = workerLineOutputLayer((text) =>
  Effect.callback<boolean, WorkerChannelError>((resume) => {
    if (outputState.broken) {
      resume(Effect.fail(new WorkerChannelError("write_failed")));
      return;
    }
    process.stdout.write(text, (error) => {
      resume(
        error
          ? Effect.fail(new WorkerChannelError("write_failed"))
          : Effect.succeed(true),
      );
    });
  }).pipe(Effect.asVoid),
);

const signal = Effect.callback<boolean>((resume) => {
  const interrupt = () => {
    process.exitCode = 130;
    resume(Effect.succeed(true));
  };
  const terminate = () => {
    process.exitCode = 143;
    resume(Effect.succeed(true));
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  return Effect.sync(() => {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
  });
});

type Channel = Effect.Success<typeof makeWorkerOperationChannel>;
type DispatchOptions = {
  readonly invalid: Effect.Effect<void, WorkerChannelError>;
  readonly pending: FiberSet.FiberSet<boolean>;
};
const dispatchLine =
  (channel: Channel, worker: ManagedPiWorker, options: DispatchOptions) =>
  (line: string) =>
    Effect.gen(function* () {
      if (yield* channel.accept(line)) return;
      const command = yield* Effect.try({
        catch: () => new WorkerChannelError("invalid_frame"),
        try: () => parseManagedPiWorkerCommand(line),
      });
      if (command.type === "shutdown") yield* channel.close;
      yield* FiberSet.run(
        options.pending,
        Effect.tryPromise({
          catch: () => new WorkerChannelError("write_failed"),
          try: () => worker.handle(command),
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              process.exitCode = 1;
            }),
          ),
          Effect.as(true),
        ),
      );
    }).pipe(Effect.catch(() => options.invalid));

const readInput = (
  dispatch: (line: string) => Effect.Effect<void, WorkerChannelError>,
) =>
  Effect.suspend(() => {
    const framer = makeWorkerInputFramer();
    return Stream.fromAsyncIterable<Uint8Array, WorkerChannelError>(
      process.stdin,
      () => new WorkerChannelError("closed"),
    ).pipe(
      Stream.runForEach((chunk) =>
        Effect.try({
          catch: () => new WorkerChannelError("invalid_frame"),
          try: () => framer.push(chunk),
        }).pipe(
          Effect.flatMap((lines) =>
            Effect.forEach(lines, dispatch, { discard: true }),
          ),
        ),
      ),
      Effect.andThen(
        Effect.try({
          catch: () => new WorkerChannelError("invalid_frame"),
          try: () => {
            framer.end();
          },
        }),
      ),
    );
  });

const program = Effect.scoped(
  Effect.gen(function* () {
    const sink = yield* WorkerLineOutput;
    const channel = yield* makeWorkerOperationChannel;
    const pending = yield* FiberSet.make<boolean, never>();
    const worker = new ManagedPiWorker(
      (event) =>
        Effect.runPromise(sink.write(encodeManagedPiWorkerEvent(event))),
      undefined,
      { operations: channel },
    );
    const close = channel.close.pipe(
      Effect.andThen(Effect.promise(() => worker.close())),
    );
    yield* Effect.addFinalizer(() => close);
    const invalid = sink.write(
      encodeManagedPiWorkerEvent({
        code: "invalid_request",
        fatal: false,
        message: "The worker input frame is invalid.",
        type: "error",
      }),
    );
    const dispatch = dispatchLine(channel, worker, { invalid, pending });
    yield* Effect.raceFirst(readInput(dispatch), signal).pipe(
      Effect.catch(() => invalid),
    );
    yield* close;
    yield* FiberSet.awaitEmpty(pending);
  }),
).pipe(
  Effect.provide(output),
  // Effect error recovery is not a Promise chain.
  // eslint-disable-next-line unicorn/prefer-top-level-await
  Effect.catch(() =>
    Effect.sync(() => {
      process.exitCode = 1;
    }),
  ),
);

await Effect.runPromise(program);
