import { Effect, Exit, Fiber, FileSystem, Schedule } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

// Test observation: filesystem notifications need not report every change.
// The startup owner, not this wait, owns the Node and its resources.
export const waitForStartupPath = (
  path: string,
  label: string,
  owner: Fiber.Fiber<void, NodeRuntimeError>,
) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const ended = Effect.fail(new Error(`Node ended before ${label}.`));
    const inspect = Effect.suspend(() => {
      const exit = owner.pollUnsafe();
      if (exit !== undefined)
        return Exit.isFailure(exit) ? Effect.failCause(exit.cause) : ended;
      return filesystem.exists(path);
    });
    yield* inspect.pipe(
      Effect.repeat({
        schedule: Schedule.spaced("20 millis"),
        until: (exists) => exists,
      }),
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () =>
          Effect.fail(
            new Error(`${label} timed out: startup path not observed.`),
          ),
      }),
      Effect.raceFirst(Fiber.join(owner).pipe(Effect.andThen(ended))),
    );
  });
