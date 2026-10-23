import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import {
  Clock,
  Config,
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Ref,
  Stdio,
  Stream,
} from "effect";

/** How long a closed parent pipe gives the process to end, in milliseconds. */
const SHUTDOWN_BUDGET = 10_000;

/**
 * The monotonic clock reading, in milliseconds, by which a closed parent pipe
 * needs the process gone. Timers run on that clock, so a wall-clock step or a
 * laptop sleep cannot move the deadline. The process entry provides it, so the
 * wait for output after the Node ends stays within the same budget.
 */
export class ShutdownDeadline extends Context.Service<
  ShutdownDeadline,
  Ref.Ref<number>
>()("maia/ShutdownDeadline") {}

/** The private lifetime pipe belongs to a Node spawned by Desktop. */
export class DesktopParent extends Context.Service<
  DesktopParent,
  {
    readonly closed: Effect.Effect<void>;
    readonly forceExit: Effect.Effect<void>;
  }
>()("maia/DesktopParent") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      return {
        // EOF or a broken pipe both mean that ownership ended.
        closed: stdio.stdin.pipe(
          Stream.runDrain,
          Effect.ignore,
          Effect.ensuring(
            Effect.sync(() => {
              process.stdin.destroy();
            }),
          ),
        ),
        // Signal this process: never signal a parent PID or an attached Node.
        forceExit: Effect.sync(() => {
          process.kill(process.pid, "SIGKILL");
        }),
      };
    }),
  ).pipe(Layer.provide(NodeStdio.layer));
}

/** Interrupt the existing Node scope to drain; bound even a stuck finalizer. */
export const withDesktopParent = <TValue, TError, TRequirements>(
  program: Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.gen(function* () {
    const parent = yield* DesktopParent;
    const node = yield* program.pipe(Effect.forkChild);
    const watch = Effect.gen(function* () {
      yield* parent.closed;
      const deadline = yield* Effect.serviceOption(ShutdownDeadline);
      if (Option.isSome(deadline)) {
        const now = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
        yield* Ref.set(deadline.value, now + SHUTDOWN_BUDGET);
      }
      // Do not wait here: the independent deadline must outlive finalization.
      yield* Fiber.interrupt(node).pipe(Effect.forkChild);
      yield* Effect.sleep(SHUTDOWN_BUDGET);
      yield* parent.forceExit;
      return yield* Effect.never;
    });
    return yield* Fiber.join(node).pipe(Effect.raceFirst(watch));
  });

/** Opt in at the process entry; ordinary foreground and service Nodes persist. */
export const withConfiguredDesktopParent = <TValue, TError, TRequirements>(
  program: Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.gen(function* () {
    const enabled = yield* Config.String("MAIA_DESKTOP_PARENT_PIPE").pipe(
      Config.withDefault("0"),
      Effect.orDie,
    );
    return yield* enabled === "1"
      ? withDesktopParent(program).pipe(Effect.provide(DesktopParent.layer))
      : program;
  });
