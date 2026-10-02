import { join } from "node:path";

import type { ConnectionExecutor, DetectedExecutor } from "@maiaos/protocol";
import { Duration, Effect, FileSystem, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { parseHarnessSearchPath } from "../../harness/installed/index.js";

import {
  parseClaudeStatus,
  parseCodexStatus,
  parseVersion,
  readClaudeEndpoint,
  readCodexEndpoint,
  type VendorAuth,
  type VendorEndpoint,
} from "./parse.js";

/** What the Node sees of one installed CLI, before Maia's own records join it. */
export type VendorCliProbe = Pick<
  DetectedExecutor,
  "accountKind" | "auth" | "binary" | "endpoint"
>;

export type VendorCliService = {
  /** Never fails: a missing, hanging or unreadable CLI reads as missing or unknown. */
  readonly detect: (
    executor: ConnectionExecutor,
  ) => Effect.Effect<VendorCliProbe>;
};

export type VendorCliInput = {
  /** The Node's own environment; the CLI gets `HOME`, `LANG`, `LC_ALL`, `PATH` and `USER` from it. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Per command; the default keeps a whole detect under the Node API deadline. */
  readonly timeout?: Duration.Input;
};

/**
 * The variables a Session inherits (`harness/<vendor>/session-launch.ts`)
 * and no vendor root: `CODEX_HOME` and `CLAUDE_CONFIG_DIR` stay unset, so
 * each CLI reports its system-default login as a Session would see it.
 */
const INHERITED_KEYS = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;
const DEFAULT_TIMEOUT = Duration.seconds(3);
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_CONFIG_BYTES = 1024 * 1024;

/** One finished command: exit code, standard output, and both streams joined. */
type Run = {
  readonly exitCode: number;
  readonly output: string;
  readonly stdout: string;
};

type Vendor = {
  readonly command: "claude" | "codex";
  readonly config: readonly string[];
  readonly readEndpoint: (text: string) => Option.Option<VendorEndpoint>;
  readonly status: readonly string[];
  readonly statusOf: (run: Run) => VendorAuth;
};

const CLAUDE: Vendor = {
  command: "claude",
  config: [".claude", "settings.json"],
  readEndpoint: (text) => Option.fromNullishOr(readClaudeEndpoint(text)),
  status: ["auth", "status", "--json"],
  statusOf: (result) => parseClaudeStatus(result.exitCode, result.stdout),
};
const CODEX: Vendor = {
  command: "codex",
  config: [".codex", "config.toml"],
  readEndpoint: (text) => Option.fromNullishOr(readCodexEndpoint(text)),
  status: ["login", "status"],
  statusOf: (result) => parseCodexStatus(result.exitCode, result.output),
};

/** Where the official installers and package managers put the CLIs. */
const usualDirectories = (home: string | undefined): readonly string[] => [
  ...(home === undefined
    ? []
    : [
        join(home, ".local", "bin"),
        join(home, ".npm-global", "bin"),
        join(home, ".bun", "bin"),
        join(home, ".claude", "local"),
      ]),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
];

type Context = {
  readonly environment: Readonly<Record<string, string>>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly home?: string;
  readonly path: string;
  readonly spawner: ChildProcessSpawner["Service"];
  readonly timeout: Duration.Input;
};

const isExecutable = (context: Context, path: string) =>
  context.fileSystem.stat(path).pipe(
    Effect.map((info) => info.type === "File" && (info.mode & 0o111) !== 0),
    Effect.orElseSucceed(() => false),
  );

/** The first PATH entry holding the name decides, as approval resolves it. */
const onNodePath = (context: Context, command: string) => {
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

const inUsualPlace = (context: Context, command: string) =>
  Effect.findFirst(usualDirectories(context.home), (directory) =>
    isExecutable(context, join(directory, command)),
  ).pipe(Effect.map(Option.map((directory) => join(directory, command))));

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
const run = (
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

const readEndpoint = (context: Context, vendor: Vendor) => {
  if (context.home === undefined) return Effect.succeedNone;
  const path = join(context.home, ...vendor.config);
  return context.fileSystem.stat(path).pipe(
    Effect.flatMap((info) =>
      info.type === "File" && Number(info.size) <= MAX_CONFIG_BYTES
        ? context.fileSystem.readFileString(path)
        : Effect.succeed(""),
    ),
    Effect.map(vendor.readEndpoint),
    Effect.orElseSucceed(() => Option.none<VendorEndpoint>()),
  );
};

const versionOf = (version: Option.Option<Run>) =>
  Option.match(
    Option.flatMap(version, (result) =>
      Option.fromNullishOr(
        result.exitCode === 0 ? parseVersion(result.stdout) : undefined,
      ),
    ),
    { onNone: () => ({}), onSome: (value) => ({ version: value }) },
  );

const probeBinary = Effect.fn("VendorCli.probeBinary")(function* (
  context: Context,
  vendor: Vendor,
  found: { readonly onNodePath: boolean; readonly path: string },
) {
  const [version, status, endpoint] = yield* Effect.all(
    [
      run(context, found.path, ["--version"]),
      run(context, found.path, vendor.status),
      readEndpoint(context, vendor),
    ],
    { concurrency: "unbounded" },
  );
  const signIn = Option.match(status, {
    onNone: (): VendorAuth => ({ auth: "unknown" }),
    onSome: vendor.statusOf,
  });
  return {
    ...signIn,
    ...Option.match(endpoint, {
      onNone: () => ({}),
      onSome: (value) => ({
        auth: "custom-endpoint" as const,
        endpoint: value,
      }),
    }),
    binary: { found: true, ...found, ...versionOf(version) },
  } satisfies VendorCliProbe;
});

const detectWith = (context: Context) =>
  Effect.fn("VendorCli.detect")(function* (executor: ConnectionExecutor) {
    const vendor = executor === "claude-code" ? CLAUDE : CODEX;
    const onPath = yield* onNodePath(context, vendor.command);
    const found = Option.isSome(onPath)
      ? onPath
      : yield* inUsualPlace(context, vendor.command);
    if (Option.isNone(found))
      return { auth: "unknown", binary: { found: false } } as const;
    return yield* probeBinary(context, vendor, {
      onNodePath: Option.isSome(onPath),
      path: found.value,
    });
  });

const inheritedEnvironment = (
  environment: VendorCliInput["environment"],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    INHERITED_KEYS.flatMap((key) => {
      const value = environment[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );

export const makeVendorCliService = (
  input: VendorCliInput,
): Effect.Effect<
  VendorCliService,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const home = input.environment.HOME;
    const context: Context = {
      environment: inheritedEnvironment(input.environment),
      fileSystem: yield* FileSystem.FileSystem,
      ...(home === undefined || home === "" ? {} : { home }),
      path: input.environment.PATH ?? "",
      spawner: yield* ChildProcessSpawner,
      timeout: input.timeout ?? DEFAULT_TIMEOUT,
    };
    return { detect: detectWith(context) };
  });
