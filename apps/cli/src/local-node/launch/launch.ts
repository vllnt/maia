import process from "node:process";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { type ProtocolError, protocolErrorSchema } from "@maiaos/sdk";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export class LocalNodeLaunchError extends Data.TaggedError(
  "LocalNodeLaunchError",
)<{ readonly message: string }> {}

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

const NODE_EXECUTABLE = "maia-node";

/**
 * The install line of the documentation for the Node, naming `version` in
 * place of `canary`. `--ignore-scripts` keeps pnpm 11 and later from stopping
 * to ask about install scripts Maia does not need, and the exclusion keeps it
 * from skipping a release published within the last day. The copy import
 * gives the native process host one link: the Node refuses an artifact that
 * pnpm hard-linked from its store. The line names `copy`: pnpm 11.28 drops
 * `clone-or-copy` from the command line and then hard-links. The pages under
 * `docs/` and the Node's README show this line, and a test reads them.
 */
export const nodeInstallCommand = (version: string) =>
  `pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/node@${version}`;

/** `launchctl` and `systemctl` each get 30 s from `maia-node service start`. */
const SERVICE_DEADLINE = "35 seconds";
const EXIT_USAGE = 64;
/** The longest stderr text of a refusal this command passes on. */
const MAX_RELAYED_TEXT = 900;
/** The signals that end a command, as the dashboard takes them. */
const SHUTDOWN_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

const profileArguments = (profile?: string): readonly string[] =>
  profile === undefined ? [] : ["--profile", profile];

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

/** Asks `maia-node` to start the profile's background service, if the profile has one. */
export const serviceStartArguments = (profile?: string): readonly string[] => [
  "service",
  "start",
  ...profileArguments(profile),
  "--json",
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

const failure = (message: string) => new LocalNodeLaunchError({ message });

const launchFailed = () =>
  failure(
    `The Node could not be started: '${NODE_EXECUTABLE}' is not on the PATH or cannot run.`,
  );

const text = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

/**
 * The part of the `--json` answer of `maia-node service start` that this
 * command reads. A release before the `version` field reports none.
 */
const decodeStarted = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        installed: Schema.Boolean,
        version: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
);
/** What `maia-node service start` found: a service, or the version of the `maia-node` that answered. */
type ServiceAnswer = {
  readonly installed: boolean;
  readonly version?: string;
};
/** A `--json` error line, whose error this command checks as a protocol error. */
const decodeErrorLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Unknown })),
);
/** The sentence of a `--json` refusal, which names the command to run by hand. */
const decodeRefusal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  ),
);

const TOO_OLD = `The '${NODE_EXECUTABLE}' on the PATH predates 'maia-node service start', so this command cannot tell whether a background service owns the Node, and starts none beside it. Update maia-node, or start the Node yourself: ${NODE_EXECUTABLE}`;

const byHand = (profile: string | undefined) =>
  `${NODE_EXECUTABLE} service start${profile === undefined ? "" : ` --profile ${profile}`}`;

/**
 * The plain text a `maia-node` refusal printed, such as a `config.toml`
 * setting it cannot use, without its JSON log records; none when empty.
 */
const plainText = (stderr: string): string | undefined => {
  const text = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("{"))
    .join("\n");
  if (text === "") return undefined;
  return text.length > MAX_RELAYED_TEXT
    ? `${text.slice(0, MAX_RELAYED_TEXT)}…`
    : text;
};

/** Why a service start failed, as `maia-node` said it, or where to look. */
const serviceRefusal = (profile: string | undefined, stderr: string) =>
  decodeRefusal(stderr).pipe(
    Effect.match({
      onFailure: () => {
        const text = plainText(stderr);
        return text === undefined
          ? `The Node's background service did not start; run '${byHand(profile)}' to see why.`
          : `The Node did not start: ${text}`;
      },
      onSuccess: ({ error }) =>
        `The Node's background service did not start: ${error.message}`,
    }),
  );

/**
 * What a finished `maia-node service start --json` says: whether the
 * profile has a background service (its manager now runs it or already did)
 * and the version of the `maia-node` that answered. An answer this command
 * cannot read fails closed and starts nothing.
 */
const serviceAnswer = (
  profile: string | undefined,
  [stdout, stderr, code]: readonly [string, string, number],
): Effect.Effect<ServiceAnswer, LocalNodeLaunchError> => {
  if (code === EXIT_USAGE) return Effect.fail(failure(TOO_OLD));
  if (code !== 0)
    return serviceRefusal(profile, stderr).pipe(
      Effect.flatMap((message) => Effect.fail(failure(message))),
    );
  return decodeStarted(stdout).pipe(
    Effect.map(({ result }) => result),
    Effect.mapError(() =>
      failure(
        `The answer of '${byHand(profile)}' was unreadable, so this command starts no Node beside a service that may own it.`,
      ),
    ),
  );
};

/** The pipes of the `service start` probe. */
const SERVICE_PIPES = {
  extendEnv: true,
  stderr: "pipe",
  stdin: "ignore",
  stdout: "pipe",
} as const;

/**
 * The probe's environment: the group's `--profile` names its target, so
 * `MAIA_PROFILE` names the profile whose settings `maia-node` reads.
 */
const serviceEnvironment = (profile: string | undefined) =>
  profile === undefined ? {} : { env: { ["MAIA_PROFILE"]: profile } };

/**
 * Asks `maia-node service start` to start the profile's background service,
 * and reads its answer with `serviceAnswer`.
 */
const startedService = (profile: string | undefined) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      NODE_EXECUTABLE,
      serviceStartArguments(profile),
      { ...SERVICE_PIPES, ...serviceEnvironment(profile) },
    );
    return yield* Effect.all(
      [
        text(handle.stdout),
        text(handle.stderr),
        Effect.map(handle.exitCode, Number),
      ],
      { concurrency: "unbounded" },
    );
  }).pipe(
    Effect.scoped,
    Effect.mapError(launchFailed),
    Effect.flatMap((answer) => serviceAnswer(profile, answer)),
    Effect.timeoutOrElse({
      duration: SERVICE_DEADLINE,
      orElse: () =>
        Effect.fail(
          failure(
            `The Node's background service did not answer within ${SERVICE_DEADLINE}.`,
          ),
        ),
    }),
  );

/**
 * The first `maia-node` on the `PATH` may belong to another install, such as
 * an older global one, so a start refuses any version but this CLI's own.
 * `service start` reports the version, so this command runs no `--version`;
 * a release too old to report one counts as an unknown version.
 */
const matchingNode = (found: string | undefined, version: string) =>
  found === version
    ? Effect.void
    : Effect.fail(
        failure(
          `The '${NODE_EXECUTABLE}' first on the PATH is ${found === undefined || found === "" ? "of an unknown version" : `version ${found}`}, not ${version} like this maia, so this command starts no Node. Install the matching Node with\n  ${nodeInstallCommand(version)}\nor put the folder of the matching ${NODE_EXECUTABLE} first on the PATH.`,
        ),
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
