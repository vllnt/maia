import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export class BootstrapNodeError extends Data.TaggedError("BootstrapNodeError")<{
  readonly message: string;
}> {}

export type BootstrapNode = {
  readonly exited: Effect.Effect<never, BootstrapNodeError>;
  readonly sendConfirmation: (
    frame: string,
  ) => Effect.Effect<void, BootstrapNodeError>;
};

export type StartBootstrapNode = (
  profile: string,
) => Effect.Effect<BootstrapNode, BootstrapNodeError, Scope.Scope>;

const CHANNEL_DESCRIPTOR = 3;
const FORCE_KILL_AFTER = "10 seconds";
const NODE_EXECUTABLE = "maia-node";

const spawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

const failure = (message: string) => new BootstrapNodeError({ message });

/**
 * Starts the `maia-node` on the `PATH`, which may be older than this CLI, so
 * it starts with `--desktop`: every release accepts that form.
 */
const spawnNode = (profile: string) =>
  ChildProcess.make(
    NODE_EXECUTABLE,
    ["--desktop", "--profile", profile, "--bootstrap-channel"],
    {
      additionalFds: { fd3: { type: "input" } },
      detached: false,
      env: { ["MAIA_DESKTOP_PARENT_PIPE"]: "1" },
      extendEnv: true,
      forceKillAfter: FORCE_KILL_AFTER,
      stderr: "ignore",
      stdin: "pipe",
      stdout: "ignore",
    },
  );

export const startBootstrapNode: StartBootstrapNode = (profile) =>
  spawnNode(profile).pipe(
    Effect.map((handle): BootstrapNode => ({
      exited: handle.exitCode.pipe(
        Effect.mapError(() => failure("The Node could not be supervised.")),
        Effect.flatMap((code) =>
          Effect.fail(failure(`The Node exited with code ${String(code)}.`)),
        ),
      ),
      sendConfirmation: (frame) =>
        Stream.make(new TextEncoder().encode(frame)).pipe(
          Stream.run(handle.getInputFd(CHANNEL_DESCRIPTOR)),
          Effect.mapError(() =>
            failure("The Node closed its confirmation channel."),
          ),
        ),
    })),
    Effect.mapError(() => failure("The Node could not be started.")),
    Effect.provide(spawner),
  );
