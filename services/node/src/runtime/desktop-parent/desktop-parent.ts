import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Config, Context, Effect, Fiber, Layer, Stdio, Stream } from "effect";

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
      // Do not wait here: the independent deadline must outlive finalization.
      yield* Fiber.interrupt(node).pipe(Effect.forkChild);
      yield* Effect.sleep("10 seconds");
      yield* parent.forceExit;
      yield* Effect.never;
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
