import { Effect, Layer, Sink, Stream } from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";

import { sshRemoteCommand } from "../../command/index.js";

/** `ssh` as the real adapter runs it, answered by a process that exits `exitCode` printing `stderr` and `stdout`. */
export const sshAnswering = (exitCode: number, stderr: string, stdout = "") =>
  sshRemoteCommand("ubuntu@vps").pipe(
    Layer.provide(
      Layer.succeed(
        Spawner.ChildProcessSpawner,
        Spawner.make(() =>
          Effect.succeed(
            Spawner.makeHandle({
              all: Stream.empty,
              exitCode: Effect.succeed(Spawner.ExitCode(exitCode)),
              exitStatus: Effect.succeed<Spawner.ExitStatus>({
                _tag: "Exited",
                code: Spawner.ExitCode(exitCode),
              }),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              pid: Spawner.ProcessId(1),
              stderr: Stream.make(new TextEncoder().encode(stderr)),
              stdin: Sink.drain,
              stdout: Stream.make(new TextEncoder().encode(stdout)),
              unref: Effect.succeed(Effect.void),
            }),
          ),
        ),
      ),
    ),
  );

export const SECRET =
  "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";
