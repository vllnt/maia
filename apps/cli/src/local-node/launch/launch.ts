import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as Scope from "effect/Scope";

import { discoveryOptionsFor } from "../index.js";

export class LocalNodeLaunchError extends Data.TaggedError(
  "LocalNodeLaunchError",
)<{ readonly message: string }> {}

/** A `maia-node` this command launched: it settles with the exit code if the process ends. */
export type LaunchedNode = {
  readonly exited: Effect.Effect<number>;
};

/**
 * Launches this machine's Node for a profile in the background. The process
 * outlives the command; closing the scope never stops it.
 */
export type StartLocalNode = (
  profile: string | undefined,
) => Effect.Effect<LaunchedNode, LocalNodeLaunchError, Scope.Scope>;

const NODE_EXECUTABLE = "maia-node";

/**
 * The start on the `PATH`, which may be older than this CLI, so it uses
 * `--desktop`: every release accepts that form (UXF-5 made it an alias).
 */
export const launchArguments = (profile?: string): readonly string[] => [
  "--desktop",
  ...(profile === undefined ? [] : ["--profile", profile]),
];

const spawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/** A process the command lets go: its own group, no standard streams. */
const DETACHED = {
  detached: true,
  extendEnv: true,
  stderr: "ignore",
  stdin: "ignore",
  stdout: "ignore",
} as const;

const launchFailed = () =>
  new LocalNodeLaunchError({
    message: `The Node could not be started: '${NODE_EXECUTABLE}' is not on the PATH or cannot run.`,
  });

/** In test mode the Node serves the CLI's test runtime root; a release build has none. */
const testEnvironment = (profile: string | undefined) =>
  Effect.map(
    Effect.orElseSucceed(discoveryOptionsFor(profile), () => ({})),
    (options): Record<string, string> =>
      "runtimeRootOverride" in options &&
      typeof options.runtimeRootOverride === "string"
        ? { ["MAIA_NODE_TEST_RUNTIME_ROOT"]: options.runtimeRootOverride }
        : {},
  );

/**
 * Starts `maia-node` detached, with no standard streams, and lets it go: the
 * Node writes its own log, and its profile lock refuses a second Node.
 */
export const startLocalNode: StartLocalNode = (profile) =>
  Effect.gen(function* () {
    const environment = yield* testEnvironment(profile);
    const handle = yield* ChildProcess.make(
      NODE_EXECUTABLE,
      launchArguments(profile),
      { ...DETACHED, env: environment },
    );
    yield* handle.unref;
    const exited = handle.exitCode.pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => -1),
    );
    return { exited };
  }).pipe(Effect.mapError(launchFailed), Effect.provide(spawner));
