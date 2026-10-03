import { delimiter, dirname, isAbsolute, join, relative } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
  workerToolDefinitions,
} from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { locate, type LocationError } from "./location.js";

/** Reserved to Maia's launch configuration, never a user MCP server. */
export const WORKER_MCP_SERVER = "maia_worker";
export const WORKER_MCP_TOOLS = workerToolDefinitions().map(({ name }) => name);
export const WORKER_MCP_ENVIRONMENT = [
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
] as const;

export type WorkerMcpLaunch = {
  readonly args: readonly string[];
  readonly command: string;
};
const RESTART = "and restart the Node";

/** The path comes before the fix, so the 256-byte failure message keeps it. */
const refused = (problem: string, path: string, fix: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `Worker MCP refuses ${problem}: ${path}. ${fix} ${RESTART}.`,
  );

const FROM_PATH = "Remove it from the Node's PATH";

/** Names the path Maia could not inspect; refusals pass through unchanged. */
const inspectionFailure =
  (path: string) =>
  (error: LocationError | NodeRuntimeError): NodeRuntimeError => {
    if (error instanceof NodeRuntimeError) return error;
    if (error._tag === "TooManyLinks")
      return refused(
        "a path with too many symbolic links",
        error.path,
        FROM_PATH,
      );
    return refused(
      `a path it cannot inspect (${error.reason._tag})`,
      path,
      "Fix its permissions or remove it from the Node's PATH",
    );
  };

const outside = (root: string, path: string): boolean => {
  const part = relative(root, path);
  return part === ".." || part.startsWith("../") || isAbsolute(part);
};

type LaunchInput = {
  readonly credential: Readonly<Record<string, string>>;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly temporaryDirectory: string;
  readonly worktree: string;
};

const credentialPresent = (credential: LaunchInput["credential"]) =>
  /^[A-Za-z0-9_-]{43}$/u.test(credential[SESSION_CREDENTIAL_VARIABLE] ?? "") &&
  /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(
    credential[SESSION_NODE_ORIGIN_VARIABLE] ?? "",
  );

const launchDirectories = (input: LaunchInput) =>
  Effect.gen(function* () {
    if (!credentialPresent(input.credential))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Worker MCP needs its Session credential and loopback origin.",
        ),
      );
    const directories = (input.environment.PATH ?? "").split(delimiter);
    if (directories.length > 128)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `Worker MCP needs a Node PATH of at most 128 entries; shorten it ${RESTART}.`,
        ),
      );
    // A relative entry follows each process's cwd, the vendor's included.
    const relativeEntry = directories.find((path) => !isAbsolute(path));
    if (relativeEntry !== undefined)
      return yield* Effect.fail(
        refused(
          "a relative PATH entry",
          JSON.stringify(relativeEntry),
          FROM_PATH,
        ),
      );
    return directories;
  });

/** The canonical worktree and temporary directory: what the worker can write. */
type Trust = { readonly roots: readonly string[] };

const workerWritable = (trust: Trust, path: string): boolean =>
  trust.roots.some((root) => !outside(root, path));

/** Someone other than the Node's owner could create or replace a name in `parent`. */
const creatable = (trust: Trust, parent: string) =>
  Effect.gen(function* () {
    if (workerWritable(trust, parent)) return true;
    const files = yield* FileSystem.FileSystem;
    return ((yield* files.stat(parent)).mode & 0o002) !== 0;
  });

/**
 * The published CLI's env-node shebang must not select a `node` the worker
 * or another user controls, now or by creating a dangling link's target.
 */
const trustedInterpreter = (directory: string, trust: Trust) =>
  Effect.gen(function* () {
    const file = join(directory, "node");
    const location = yield* locate(file);
    const holder = location.exists ? dirname(location.path) : location.parent;
    if (yield* creatable(trust, holder))
      return yield* Effect.fail(
        refused(
          "a node interpreter the coding Session or another user can write",
          file,
          "Remove the link or its directory from the Node's PATH",
        ),
      );
  }).pipe(Effect.mapError(inspectionFailure(join(directory, "node"))));

/** An existing PATH entry: refused when anyone but the owner can write it. */
const existingEntry = (directory: string, path: string, trust: Trust) =>
  Effect.gen(function* () {
    if (workerWritable(trust, directory) || workerWritable(trust, path))
      return yield* Effect.fail(
        refused(
          "a PATH entry the coding Session can write",
          directory,
          FROM_PATH,
        ),
      );
    const files = yield* FileSystem.FileSystem;
    const info = yield* files.stat(path);
    if (info.type !== "Directory") return Option.none();
    if ((info.mode & 0o002) !== 0)
      return yield* Effect.fail(
        refused(
          "a world-writable PATH entry",
          directory,
          `${FROM_PATH} or run chmod o-w on it`,
        ),
      );
    yield* trustedInterpreter(path, trust);
    return Option.some(path);
  });

/**
 * One PATH entry: its canonical directory, or none when it cannot supply a
 * binary. Maia skips a missing entry unless someone else could create it.
 */
const trustedEntry = (directory: string, trust: Trust) =>
  Effect.gen(function* () {
    const location = yield* locate(directory);
    if (location.exists)
      return yield* existingEntry(directory, location.path, trust);
    if (yield* creatable(trust, location.parent))
      return yield* Effect.fail(
        refused(
          "a missing PATH entry the coding Session or another user could create",
          directory,
          FROM_PATH,
        ),
      );
    return Option.none<string>();
  }).pipe(Effect.mapError(inspectionFailure(directory)));

/** Maia checks every entry, even one that does not yet contain maia or node. */
const trustedDirectories = Effect.fn("WorkerMcp.trustedDirectories")(function* (
  input: LaunchInput,
) {
  const files = yield* FileSystem.FileSystem;
  const directories = yield* launchDirectories(input);
  const roots = yield* Effect.forEach(
    [input.worktree, input.temporaryDirectory],
    (path) => files.realPath(path),
  ).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP cannot resolve the Session's worktree or temporary directory.",
      ),
    ),
  );
  const trust: Trust = { roots };
  const kept = yield* Effect.forEach(directories, (directory) =>
    trustedEntry(directory, trust),
  );
  return { directories: kept.flatMap((entry) => Option.toArray(entry)), trust };
});

/** A regular `maia` file in `directory`; a dangling link counts as absent. */
const maiaIn = (directory: string) =>
  Effect.gen(function* () {
    const location = yield* locate(join(directory, "maia"));
    if (!location.exists) return Option.none<string>();
    const files = yield* FileSystem.FileSystem;
    const info = yield* files.stat(location.path);
    return info.type === "File" ? Option.some(location.path) : Option.none();
  }).pipe(Effect.mapError(inspectionFailure(join(directory, "maia"))));

const firstMaia = (
  directories: readonly string[],
): Effect.Effect<
  Option.Option<string>,
  NodeRuntimeError,
  FileSystem.FileSystem
> => {
  const [directory, ...rest] = directories;
  return directory === undefined
    ? Effect.succeed(Option.none())
    : Effect.flatMap(maiaIn(directory), (found) =>
        Option.isSome(found) ? Effect.succeed(found) : firstMaia(rest),
      );
};

const resolveCommand = Effect.fn("WorkerMcp.resolveCommand")(function* (
  input: LaunchInput,
) {
  const { directories, trust } = yield* trustedDirectories(input);
  const command = yield* firstMaia(directories);
  if (Option.isNone(command))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        `Worker MCP found no maia on the Node's PATH; install the Maia CLI into a PATH directory ${RESTART}.`,
      ),
    );
  if (yield* creatable(trust, dirname(command.value)))
    return yield* Effect.fail(
      refused(
        "a maia the coding Session or another user can write",
        command.value,
        "Install the Maia CLI in a directory only its owner can write",
      ),
    );
  return { command: command.value, directories };
});

/**
 * Resolve the installed CLI before entering the worker cwd. The fixed shell
 * changes to /, sets PATH to the directories Maia checked and execs the CLI.
 * Whatever PATH the vendor passes on, the CLI's env-node shebang searches the
 * checked directories, and a development launcher cannot select code from
 * the worker's checkout. The shell never interprets input as source.
 */
export const prepareWorkerMcp = (input: LaunchInput) =>
  resolveCommand(input).pipe(
    Effect.map(({ command, directories }): WorkerMcpLaunch => ({
      args: [
        "-c",
        'cd / && PATH="$1" && export PATH && shift && exec "$@"',
        "maia-worker-mcp",
        directories.join(delimiter),
        command,
        "mcp",
        "--worker",
      ],
      command: "/bin/sh",
    })),
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError
        ? error
        : makeNodeRuntimeError(
            "configuration_invalid",
            "Worker MCP cannot inspect the Node's PATH.",
          ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
