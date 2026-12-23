import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, Layer, type PlatformError } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
  make as makeSpawner,
} from "effect/process/ChildProcessSpawner";

/** The real child processes the release code runs on in tests. */
export const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/**
 * A process that looks like a pnpm install in `directory`: it names the
 * directory in `--dir`, as the installer does, and runs until a test stops it
 * or its scope closes.
 */
export const runningInstallIn = (directory: string) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make("sh", ["-c", "sleep 60; :", "sh", "--dir", directory], {
        stderr: "ignore",
        stdin: "ignore",
        stdout: "ignore",
      }),
    ),
  );

/** Stops a process and waits until it has gone. */
export const stopProcess = (handle: ChildProcessHandle) =>
  handle.kill().pipe(Effect.andThen(handle.exitCode), Effect.ignore);

/** The real child processes, except that `pgrep` fails as it does when the process list is unreadable. */
export const spawnerWithoutProcessList = Layer.effect(
  ChildProcessSpawner,
  Effect.gen(function* () {
    const real = yield* ChildProcessSpawner;
    return makeSpawner((command) =>
      real.spawn(
        command._tag === "StandardCommand" &&
          command.command === "/usr/bin/pgrep"
          ? ChildProcess.make("sh", ["-c", "exit 3"])
          : command,
      ),
    );
  }),
).pipe(Layer.provide(spawnerLayer));

/** The real child processes, except that `beforeProbe` runs as `pgrep` starts, between a check and what follows it. */
export const spawnerProbing = (
  beforeProbe: Effect.Effect<void, PlatformError.PlatformError>,
) =>
  Layer.effect(
    ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner;
      return makeSpawner((command) =>
        (command._tag === "StandardCommand" &&
        command.command === "/usr/bin/pgrep"
          ? beforeProbe
          : Effect.void
        ).pipe(Effect.andThen(real.spawn(command))),
      );
    }),
  ).pipe(Layer.provide(spawnerLayer));

/** The real file system and child processes the release code runs on in tests. */
export const platformLayer = Layer.mergeAll(NodeFileSystem.layer, spawnerLayer);
