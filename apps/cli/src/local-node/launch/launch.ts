import process from "node:process";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { type ProtocolError, protocolErrorSchema } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  launchFailed,
  type LocalNodeLaunchError,
  matchingNode,
  NODE_EXECUTABLE,
  profileArguments,
} from "./node-executable/index.js";
import { startedService } from "./service/index.js";

/**
 * How a launched `maia-node` ended: its exit code and, when it said why, the
 * error it wrote to its `--error-file`.
 */
export type NodeExit = {
  readonly code: number;
  readonly error?: ProtocolError;
};

/**
 * A Node this command started. A process it launched settles `exited` if it
 * ends; a service the manager runs never settles it, as the manager, not
 * this command, restarts that Node.
 */
export type LaunchedNode = {
  readonly exited: Effect.Effect<NodeExit>;
  readonly via: "process" | "service";
};

/**
 * Starts this machine's Node for a profile in the background: through its
 * service manager when the profile has a background service, otherwise as a
 * process that outlives the command, once that `maia-node` reports
 * `version`, this CLI's own. Closing the scope never stops it.
 */
export type StartLocalNode = (
  profile: string | undefined,
  version: string,
) => Effect.Effect<LaunchedNode, LocalNodeLaunchError, Scope.Scope>;

/** The signals that end a command, as the dashboard takes them. */
const SHUTDOWN_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

/**
 * The start of a `maia-node` of this CLI's version, which writes why it
 * failed, as its `--json` error line, to `errorFile`.
 */
export const launchArguments = (
  errorFile: string,
  profile?: string,
): readonly string[] => [
  "--desktop",
  ...profileArguments(profile),
  "--error-file",
  errorFile,
];

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const spawner = Layer.merge(
  NodeChildProcessSpawner.layer.pipe(Layer.provide(platform)),
  platform,
);

/** A process the command lets go: its own group, no standard streams. */
const DETACHED = {
  detached: true,
  extendEnv: true,
  stderr: "ignore",
  stdin: "ignore",
  stdout: "ignore",
} as const;

/** A `--json` error line, whose error this command checks as a protocol error. */
const decodeErrorLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Unknown })),
);

/** The protocol error a `--json` error line holds, if it holds a valid one. */
const errorOf = (line: string): ProtocolError | undefined => {
  const decoded = Option.getOrUndefined(decodeErrorLine(line.trim()));
  if (decoded === undefined) return undefined;
  const checked = protocolErrorSchema.safeParse(decoded.error);
  return checked.success ? checked.data : undefined;
};

/** The exit code of a launched Node and the error it wrote, read once it ended. */
const nodeExit = (
  exitCode: Effect.Effect<number, unknown>,
  errorFile: string,
): Effect.Effect<NodeExit, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const code = yield* exitCode.pipe(Effect.orElseSucceed(() => -1));
    const fileSystem = yield* FileSystem.FileSystem;
    const line = yield* fileSystem
      .readFileString(errorFile)
      .pipe(Effect.orElseSucceed(() => ""));
    const error = errorOf(line);
    return error === undefined ? { code } : { code, error };
  });

/**
 * While the scope is open, Ctrl-C or another shutdown signal interrupts the
 * fiber that opened it instead of ending the process at once, so the scope
 * still closes and the command exits 130, as an interrupted command does.
 * The signals' default handling comes back once the scope has closed.
 */
const interruptOnShutdown = Effect.withFiber((fiber) => {
  const interrupt = () => {
    fiber.interruptUnsafe();
  };
  return Effect.acquireRelease(
    Effect.sync(() => {
      SHUTDOWN_SIGNALS.forEach((signal) => process.on(signal, interrupt));
    }),
    () =>
      Effect.sync(() => {
        SHUTDOWN_SIGNALS.forEach((signal) => process.off(signal, interrupt));
      }),
  );
});

/**
 * Starts `maia-node` detached, with no standard streams, and lets it go. It
 * inherits this command's environment, so it reads the same `config.toml`
 * and serves the `runtime.root` this command looks in. Its `--error-file`
 * lies in a private folder that the scope removes, after Ctrl-C too; the
 * Node opens the file as it starts, so a later failure never reaches a file
 * someone else made there.
 */
const spawnNode = (profile: string | undefined) =>
  Effect.gen(function* () {
    yield* interruptOnShutdown;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "maia-node-start-",
    });
    const errorFile = path.join(folder, "error.json");
    const handle = yield* ChildProcess.make(
      NODE_EXECUTABLE,
      launchArguments(errorFile, profile),
      DETACHED,
    );
    yield* handle.unref;
    const exited = nodeExit(
      Effect.map(handle.exitCode, Number),
      errorFile,
    ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
    return { exited, via: "process" } satisfies LaunchedNode;
  }).pipe(Effect.mapError(launchFailed));

/**
 * Starts the Node through its background service when the profile has one, so
 * the Node keeps the service's pinned release, entry and environment, and
 * the manager restarts it. Without one it launches `maia-node` detached, once
 * it reports this CLI's version: the Node writes its own log, and its profile
 * lock refuses a second Node.
 */
export const startLocalNode: StartLocalNode = (profile, version) =>
  startedService(profile).pipe(
    Effect.flatMap((answer) =>
      answer.installed
        ? Effect.succeed<LaunchedNode>({ exited: Effect.never, via: "service" })
        : Effect.andThen(
            matchingNode(answer.version, version),
            spawnNode(profile),
          ),
    ),
    Effect.provide(spawner),
  );
