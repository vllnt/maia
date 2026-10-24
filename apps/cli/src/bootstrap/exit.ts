import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

type Output = {
  readonly on: (event: "close" | "error", listener: () => void) => unknown;
  readonly writableLength: number;
  readonly write: (chunk: string, callback?: () => void) => unknown;
};

type ExitingProcess = {
  readonly exit: (code: number) => void;
  readonly stderr: Output;
  readonly stdout: Output;
};

const EXIT_INTERRUPTED = 130;

/**
 * Twin of `watch` in services/node/src/bin/exit.ts: keep the two in step.
 * Watches a stream from the start and returns its drain. An empty write
 * completes after every earlier write; a stream that fails or closes takes no
 * more output. A reader that closes fails its stream with EPIPE, and the error
 * listener keeps that error from replacing the command's exit code. Skip a
 * stream with nothing queued: on macOS even an empty write fails with EPIPE
 * once the reader has closed.
 */
const watch = (output: Output): Effect.Effect<Effect.Effect<true>> =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<true>();
    const end = () => {
      Deferred.doneUnsafe(ended, Effect.succeed(true));
    };
    output.on("error", end);
    output.on("close", end);
    const flushed = Effect.callback<true>((resume) => {
      if (output.writableLength === 0) {
        resume(Effect.succeed(true));
        return;
      }
      output.write("", () => {
        resume(Effect.succeed(true));
      });
    });
    return Effect.raceFirst(Deferred.await(ended), flushed);
  });

/**
 * An interrupted program exits 130 without output, as a shell reports an
 * interrupted command; an unexpected failure prints its cause and exits 1.
 */
const exitCode = (exit: Exit.Exit<number>, stderr: Output): number => {
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) return EXIT_INTERRUPTED;
  stderr.write(`${Cause.pretty(exit.cause)}\n`);
  return 1;
};

/**
 * Runs the program as its own fiber, so its end stops the fibers it forked.
 * Then waits for stdout and stderr to reach their readers and exits with the
 * program's code, 0 included: a handle the program left open cannot keep the
 * process alive. No deadline, since a pager reads at its own pace. A stream
 * whose reader closes takes no more output and keeps the code.
 */
export const exitAfterOutput = (
  program: Effect.Effect<number>,
  host: ExitingProcess,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const drains = [yield* watch(host.stdout), yield* watch(host.stderr)];
    const running = yield* Effect.forkChild(program, {
      startImmediately: true,
    });
    const code = exitCode(yield* Fiber.await(running), host.stderr);
    yield* Effect.all(drains, { concurrency: "unbounded", discard: true });
    host.exit(code);
  });
