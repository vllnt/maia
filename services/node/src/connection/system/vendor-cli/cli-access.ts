import { join } from "node:path";

import type { EXECUTOR_IDS } from "@maiaos/protocol";
import { Duration, Effect, FileSystem, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { parseHarnessSearchPath } from "../../../harness/installed/index.js";

import type { EndpointReading, VendorAuth } from "./parse/index.js";

const MAX_OUTPUT_BYTES = 64 * 1024;

/** One finished command: exit code, standard output, and both streams joined. */
export type Run = {
  readonly exitCode: number;
  readonly output: string;
  readonly stdout: string;
};

export type Vendor = {
  readonly command: "claude" | "codex";
  readonly config: readonly string[];
  readonly readEndpoint: (text: string) => EndpointReading;
  readonly status: readonly string[];
  readonly statusOf: (run: Run) => VendorAuth;
  /** The version in what `--version` prints. */
  readonly versionOf: (stdout: string) => string | undefined;
};

export const SYSTEM_DIRECTORIES = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
];

export type Context = {
  readonly codexWorkerPromptArguments: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly home?: string;
  readonly path: string;
  readonly spawner: ChildProcessSpawner["Service"];
  readonly systemDirectories: readonly string[];
  readonly timeout: Duration.Input;
};

/** What decides where the lookup finds a CLI: the files, the home and the PATH of the Node. */
export type Search = Pick<
  Context,
  "fileSystem" | "home" | "path" | "systemDirectories"
>;

/** Where the official installers and package managers put the CLIs. */
const usualDirectories = (context: Search): readonly string[] => [
  ...(context.home === undefined
    ? []
    : [
        join(context.home, ".local", "bin"),
        join(context.home, ".npm-global", "bin"),
        join(context.home, ".bun", "bin"),
        join(context.home, ".claude", "local"),
      ]),
  ...context.systemDirectories,
];

const isExecutable = (context: Search, path: string) =>
  context.fileSystem.stat(path).pipe(
    Effect.map((info) => info.type === "File" && (info.mode & 0o111) !== 0),
    Effect.orElseSucceed(() => false),
  );

/** The first PATH entry holding the name decides, as approval resolves it. */
export const onNodePath = (context: Search, command: string) => {
  const search = parseHarnessSearchPath(context.path);
  const directories = search.state === "valid" ? search.directories : [];
  return Effect.findFirst(directories, (directory) =>
    context.fileSystem
      .exists(join(directory, command))
      .pipe(Effect.orElseSucceed(() => false)),
  ).pipe(
    Effect.map(Option.map((directory) => join(directory, command))),
    Effect.flatMap((found) =>
      Option.isNone(found)
        ? Effect.succeedNone
        : Effect.map(isExecutable(context, found.value), (ok) =>
            ok ? found : Option.none<string>(),
          ),
    ),
  );
};

const inUsualPlace = (context: Search, command: string) =>
  Effect.findFirst(usualDirectories(context), (directory) =>
    isExecutable(context, join(directory, command)),
  ).pipe(Effect.map(Option.map((directory) => join(directory, command))));

/** The binary of one CLI, and whether the Node's PATH resolves its name to it. */
export const locate = Effect.fn("VendorCli.locate")(function* (
  context: Search,
  name: typeof EXECUTOR_IDS.pi | Vendor["command"],
) {
  const onPath = yield* onNodePath(context, name);
  const found = Option.isSome(onPath)
    ? onPath
    : yield* inUsualPlace(context, name);
  return Option.map(found, (path) => ({
    onNodePath: Option.isSome(onPath),
    path,
  }));
});

/**
 * Where a Node with this home and PATH finds one vendor CLI, without running
 * it: the lookup `detect` starts with. A Session uses the CLI when
 * `onNodePath` is true, so whoever writes the environment of a Node (a
 * service definition) reads its PATH from here.
 */
export const locateVendorCli = (
  search: {
    readonly home: string;
    readonly path: string;
    readonly systemDirectories?: readonly string[];
  },
  name: Vendor["command"],
) =>
  FileSystem.FileSystem.use((fileSystem) =>
    locate(
      {
        fileSystem,
        home: search.home,
        path: search.path,
        systemDirectories: search.systemDirectories ?? SYSTEM_DIRECTORIES,
      },
      name,
    ),
  );

const bounded = <TError>(stream: Stream.Stream<Uint8Array, TError>) =>
  stream.pipe(
    Stream.runFold(
      () => Buffer.alloc(0),
      (collected: Buffer, chunk: Uint8Array) =>
        collected.byteLength >= MAX_OUTPUT_BYTES
          ? collected
          : Buffer.concat([collected, chunk]).subarray(0, MAX_OUTPUT_BYTES),
    ),
    Effect.map((bytes) => bytes.toString("utf8")),
  );

/** The exact environment, no stdin, and a hard kill half a second after a stop. */
const command = (
  context: Context,
  path: string,
  arguments_: readonly string[],
) =>
  ChildProcess.make(path, [...arguments_], {
    cwd: context.home ?? "/",
    env: context.environment,
    extendEnv: false,
    forceKillAfter: Duration.millis(500),
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });

/** One bounded command; a timeout or spawn failure reads as none, and the scope ends the process. */
export const run = (
  context: Context,
  path: string,
  arguments_: readonly string[],
): Effect.Effect<Option.Option<Run>> =>
  Effect.gen(function* () {
    const handle = yield* context.spawner.spawn(
      command(context, path, arguments_),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [bounded(handle.stdout), bounded(handle.stderr), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return {
      exitCode: Number(exitCode),
      output: `${stdout}\n${stderr}`,
      stdout,
    };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(context.timeout),
    Effect.orElseSucceed(() => Option.none<Run>()),
  );
