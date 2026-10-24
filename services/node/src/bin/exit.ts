import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Ref,
  Runtime,
} from "effect";

import { ShutdownDeadline } from "../runtime/desktop-parent/index.js";

type Output = {
  readonly on: (event: "close" | "error", listener: () => void) => unknown;
  readonly writableLength: number;
  readonly write: (chunk: string, callback: () => void) => unknown;
};

type ExitingProcess = {
  readonly exit: (code: number) => void;
  readonly stderr: Output;
  readonly stdout: Output;
};

/** How long, in milliseconds, the process waits for readers to take its output once the command ends. */
const OUTPUT_DEADLINE = 5000;

/**
 * Twin of `watch` in apps/cli/src/bootstrap/exit.ts: keep the two in step.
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

/** A drained interrupt is a clean stop (systemd logs no failure for a restart). */
const exitCode = (exit: Exit.Exit<number>): number => {
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) return 0;
  return Runtime.getErrorExitCode(Cause.squash(exit.cause));
};

/**
 * Waits for every drain up to OUTPUT_DEADLINE, and never past the shutdown
 * deadline that a closed Desktop parent pipe sets. None when time runs out.
 */
const drainBy = (
  drains: readonly Effect.Effect<true>[],
  deadline: Ref.Ref<number>,
): Effect.Effect<Option.Option<void>> =>
  Effect.gen(function* () {
    const now = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
    // A wait of 0 or less ends at once.
    const left = (yield* Ref.get(deadline)) - now;
    return yield* Effect.all(drains, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.timeoutOption(Math.min(OUTPUT_DEADLINE, left)));
  });

/**
 * Runs the command, then waits for stdout and stderr to reach their readers
 * (see drainBy), and leaves with the command's code. Signals cannot cut that
 * wait short. A failed stream loses its own queued output but neither the
 * code nor the other stream's output. Exit 0 after drained output waits for
 * the event loop instead: a Node that keeps its profile lock for an unsettled
 * telemetry write lives until that write settles. A closed Desktop parent pipe
 * interrupts the command without a signal, so an interrupt leaves explicitly,
 * even while a telemetry write holds the lock.
 */
export const exitAfterOutput = (
  command: Effect.Effect<number>,
  host: ExitingProcess,
): Effect.Effect<void> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const drains = [yield* watch(host.stdout), yield* watch(host.stderr)];
      // runMain installs its SIGINT and SIGTERM listeners after starting the
      // fiber, and leaves them installed if the fiber already finished.
      yield* Effect.yieldNow;
      // The command runs as its own fiber, so its end interrupts and awaits
      // the fibers it forked, such as the Desktop wrapper's Node. A signal
      // interrupts this wait instead: pass it on and await the command. A
      // signal during that cleanup ends the fiber interrupted, so keep the
      // command's own exit.
      const outcome = yield* Deferred.make<Exit.Exit<number>>();
      const deadline = yield* Ref.make(Number.POSITIVE_INFINITY);
      const running = yield* Effect.forkChild(
        command.pipe(
          Effect.onExit((exit) => Deferred.succeed(outcome, exit)),
          Effect.provideService(ShutdownDeadline, deadline),
        ),
        { startImmediately: true },
      );
      yield* Effect.exit(restore(Fiber.await(running)));
      yield* Fiber.interrupt(running);
      const exit = yield* Deferred.await(outcome);
      const code = exitCode(exit);
      const inTime = yield* drainBy(drains, deadline);
      if (code !== 0 || Exit.isFailure(exit) || Option.isNone(inTime)) {
        host.exit(code);
      }
    }),
  );

/**
 * A signal during the drain after exit 0 ends the fiber interrupted; runMain
 * then exits 0. Once the fiber ends, runMain removes its listeners, so a later
 * signal takes its default action.
 */
const teardown: Runtime.Teardown = (exit, onExit) => {
  if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
    Runtime.defaultTeardown(exit, onExit);
    return;
  }
  onExit(0);
};

/** The process entry: runMain owns SIGINT and SIGTERM for the whole run. */
export const runCommand = (
  command: Effect.Effect<number>,
  host: ExitingProcess,
): void => {
  NodeRuntime.runMain(exitAfterOutput(command, host), {
    disableErrorReporting: true,
    teardown,
  });
};
