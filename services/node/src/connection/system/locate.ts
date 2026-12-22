import { join } from "node:path";

import type {
  ConnectionDetectResult,
  ConnectionExecutor,
  DetectedExecutor,
} from "@maiaos/protocol";
import type { EXECUTOR_IDS } from "@maiaos/protocol";
import { Duration, Effect, FileSystem, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { parseHarnessSearchPath } from "../../harness/installed/index.js";

import {
  type EndpointReading,
  parseClaudeStatus,
  parseCodexStatus,
  parseCodexVersion,
  parseVersion,
  readClaudeEndpoint,
  readCodexEndpoint,
  type VendorAuth,
} from "./parse.js";

/** What the Node sees of one installed CLI, before Maia's own records join it. */
export type VendorCliProbe = Pick<
  DetectedExecutor,
  "accountKind" | "auth" | "binary" | "endpoint" | "workerPrompt"
>;

export type DetectOptions = {
  /** Find the binary and read `--version` alone: no sign-in status, no config file, no prompt render. */
  readonly versionOnly?: boolean;
  /** Render Codex's worker prompt (default true); setup never reads the result, so it passes false. */
  readonly workerPrompt?: boolean;
};

export type VendorCliService = {
  /**
   * The version on the line `--version` of the Codex at `path` prints for
   * itself, read as `detect` reads Codex's; none when it hangs past the
   * deadline, fails or prints no such line.
   */
  readonly codexVersion: (path: string) => Effect.Effect<Option.Option<string>>;
  /**
   * Never fails: a missing, hanging or unreadable CLI reads as missing or
   * unknown. The service reads at most two executors at once, across requests.
   */
  readonly detect: (
    executor: ConnectionExecutor,
    options?: DetectOptions,
  ) => Effect.Effect<VendorCliProbe>;
  /** Where the Node finds `pi`, without running it; never fails, like `detect`. */
  readonly locatePi: () => Effect.Effect<DetectedExecutor["binary"]>;
  /**
   * The SHA-256 of the file a path runs, as an approval records it; cached
   * by file identity, so the service reads an unchanged binary once. None when
   * it cannot read the file.
   */
  /** The maia a Session runs; never fails, like `detect`. */
  readonly sessionCli: () => Effect.Effect<SessionCli>;
  readonly sha256: (path: string) => Effect.Effect<Option.Option<string>>;
};

export type SessionCli = NonNullable<ConnectionDetectResult["sessionCli"]>;

export type VendorCliInput = {
  /** The `-c` overrides every Codex worker launches with to cut its prompt (D-105). */
  readonly codexWorkerPromptArguments: readonly string[];
  /** The Node's own environment; the CLI gets `HOME`, `LANG`, `LC_ALL`, `PATH` and `USER` from it. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The Node's own version, which the maia a Session runs must print. */
  readonly maiaVersion: string;
  /** Searched after the home ones; the default is where system package managers put the CLIs. */
  readonly systemDirectories?: readonly string[];
  /** Per command; the default keeps a whole detect under the Node API deadline. */
  readonly timeout?: Duration.Input;
};

/**
 * The variables a Session inherits (`harness/<vendor>/session-launch.ts`)
 * and no vendor root: `CODEX_HOME` and `CLAUDE_CONFIG_DIR` stay unset, so
 * each CLI reports its system-default login as a Session would see it.
 */
export const INHERITED_KEYS = [
  "HOME",
  "LANG",
  "LC_ALL",
  "PATH",
  "USER",
] as const;
export const DEFAULT_TIMEOUT = Duration.seconds(3);
export const MAX_OUTPUT_BYTES = 64 * 1024;
/** One digest per installed binary path; eight cover renames. */
export const MAX_DIGESTS = 8;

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

export const CLAUDE: Vendor = {
  command: "claude",
  config: [".claude", "settings.json"],
  readEndpoint: readClaudeEndpoint,
  status: ["auth", "status", "--json"],
  statusOf: (result) => parseClaudeStatus(result.exitCode, result.stdout),
  versionOf: parseVersion,
};
export const CODEX: Vendor = {
  command: "codex",
  config: [".codex", "config.toml"],
  readEndpoint: readCodexEndpoint,
  status: ["login", "status"],
  statusOf: (result) => parseCodexStatus(result.exitCode, result.output),
  versionOf: parseCodexVersion,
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
