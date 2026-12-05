import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { discoveryOptionsFor } from "../index.js";

export class LocalNodeLaunchError extends Data.TaggedError(
  "LocalNodeLaunchError",
)<{ readonly message: string }> {}

/**
 * A Node this command started. A process it launched settles `exited` with
 * its exit code if it ends; a service the manager runs never settles it, as
 * the manager, not this command, restarts that Node.
 */
export type LaunchedNode = {
  readonly exited: Effect.Effect<number>;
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
/** `launchctl` and `systemctl` each get 30 s from `maia-node service start`. */
const SERVICE_DEADLINE = "35 seconds";
const VERSION_DEADLINE = "10 seconds";
const EXIT_USAGE = 64;

const profileArguments = (profile?: string): readonly string[] =>
  profile === undefined ? [] : ["--profile", profile];

/**
 * The start on the `PATH`, which may be older than this CLI, so it uses
 * `--desktop`: every release accepts that form (UXF-5 made it an alias).
 */
export const launchArguments = (profile?: string): readonly string[] => [
  "--desktop",
  ...profileArguments(profile),
];

/** Asks `maia-node` to start the profile's background service, if the profile has one. */
export const serviceStartArguments = (profile?: string): readonly string[] => [
  "service",
  "start",
  ...profileArguments(profile),
  "--json",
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

const failure = (message: string) => new LocalNodeLaunchError({ message });

const launchFailed = () =>
  failure(
    `The Node could not be started: '${NODE_EXECUTABLE}' is not on the PATH or cannot run.`,
  );

/**
 * In test mode the Node serves the CLI's test runtime root. A release build
 * defines `MAIA_RELEASE_BUILD`, which folds this branch away with the name it
 * passes, so a release has none (`scripts/lib/release-build.mjs`).
 */
const testEnvironment = (
  profile: string | undefined,
): Effect.Effect<Record<string, string>> =>
  typeof MAIA_RELEASE_BUILD === "undefined"
    ? Effect.map(
        Effect.orElseSucceed(discoveryOptionsFor(profile), () => ({})),
        (options): Record<string, string> =>
          "runtimeRootOverride" in options &&
          typeof options.runtimeRootOverride === "string"
            ? { ["MAIA_NODE_TEST_RUNTIME_ROOT"]: options.runtimeRootOverride }
            : {},
      )
    : Effect.succeed({});

const text = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

/** The part of the `--json` answer of `maia-node service start` that this command reads. */
const decodeStarted = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ result: Schema.Struct({ installed: Schema.Boolean }) }),
  ),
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
 * What a finished `maia-node service start --json` says: true when the
 * profile has a background service (its manager now runs it or already did),
 * false when it has none. An answer this command cannot read fails closed
 * and starts nothing.
 */
const serviceAnswer = (
  profile: string | undefined,
  [stdout, stderr, code]: readonly [string, string, number],
): Effect.Effect<boolean, LocalNodeLaunchError> => {
  if (code === EXIT_USAGE) return Effect.fail(failure(TOO_OLD));
  if (code !== 0)
    return decodeRefusal(stderr).pipe(
      Effect.match({
        onFailure: () =>
          `The Node's background service did not start; run '${byHand(profile)}' to see why.`,
        onSuccess: ({ error }) =>
          `The Node's background service did not start: ${error.message}`,
      }),
      Effect.flatMap((message) => Effect.fail(failure(message))),
    );
  return decodeStarted(stdout).pipe(
    Effect.map(({ result }) => result.installed),
    Effect.mapError(() =>
      failure(
        `The answer of '${byHand(profile)}' was unreadable, so this command starts no Node beside a service that may own it.`,
      ),
    ),
  );
};

/**
 * Asks `maia-node service start` to start the profile's background service,
 * and reads its answer with `serviceAnswer`.
 */
const startedService = (profile: string | undefined) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      NODE_EXECUTABLE,
      serviceStartArguments(profile),
      { extendEnv: true, stderr: "pipe", stdin: "ignore", stdout: "pipe" },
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

/** The version `maia-node --version` prints, or none when it fails. */
const nodeVersion = Effect.gen(function* () {
  const handle = yield* ChildProcess.make(NODE_EXECUTABLE, ["--version"], {
    extendEnv: true,
    stderr: "ignore",
    stdin: "ignore",
    stdout: "pipe",
  });
  const [stdout, code] = yield* Effect.all(
    [text(handle.stdout), Effect.map(handle.exitCode, Number)],
    { concurrency: "unbounded" },
  );
  return code === 0 ? stdout.trim() : undefined;
}).pipe(
  Effect.scoped,
  Effect.mapError(launchFailed),
  Effect.timeoutOrElse({
    duration: VERSION_DEADLINE,
    orElse: () => Effect.void,
  }),
);

/**
 * The first `maia-node` on the `PATH` may belong to another install, such as
 * an older global one, so a start refuses any version but this CLI's own.
 */
const matchingNode = (version: string) =>
  Effect.flatMap(nodeVersion, (found) =>
    found === version
      ? Effect.void
      : Effect.fail(
          failure(
            `The '${NODE_EXECUTABLE}' first on the PATH is ${found === undefined || found === "" ? "of an unknown version" : `version ${found}`}, not ${version} like this maia, so this command starts no Node. Install the matching Node with 'pnpm add -g @maiaos/node@${version}', or put the folder of the matching ${NODE_EXECUTABLE} first on the PATH.`,
          ),
        ),
  );

/** Starts `maia-node` detached, with no standard streams, and lets it go. */
const spawnNode = (profile: string | undefined) =>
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
    Effect.flatMap((installed) =>
      installed
        ? Effect.succeed<LaunchedNode>({ exited: Effect.never, via: "service" })
        : Effect.andThen(matchingNode(version), spawnNode(profile)),
    ),
    Effect.provide(spawner),
  );
