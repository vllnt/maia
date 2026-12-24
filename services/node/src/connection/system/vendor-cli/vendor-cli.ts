import { createHash } from "node:crypto";
import { join } from "node:path";

import type {
  ConnectionDetectResult,
  ConnectionExecutor,
  DetectedExecutor,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import {
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Semaphore,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { parseHarnessSearchPath } from "../../../harness/installed/index.js";

import {
  judgeWorkerPrompt,
  PROMPT_INPUT_ARGUMENTS,
  SENTINEL_SKILL,
  SENTINEL_SKILL_NAME,
  type WorkerPromptCheck,
} from "./codex-prompt/index.js";
import { readCliConfigFile } from "./config-file.js";
import {
  type EndpointReading,
  parseClaudeStatus,
  parseCodexStatus,
  parseCodexVersion,
  parseVersion,
  readClaudeEndpoint,
  readCodexEndpoint,
  type VendorAuth,
} from "./parse/index.js";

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
const INHERITED_KEYS = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;
const DEFAULT_TIMEOUT = Duration.seconds(3);
const MAX_OUTPUT_BYTES = 64 * 1024;
/** One digest per installed binary path; eight cover renames. */
const MAX_DIGESTS = 8;

/** One finished command: exit code, standard output, and both streams joined. */
type Run = {
  readonly exitCode: number;
  readonly output: string;
  readonly stdout: string;
};

type Vendor = {
  readonly command: "claude" | "codex";
  readonly config: readonly string[];
  readonly readEndpoint: (text: string) => EndpointReading;
  readonly status: readonly string[];
  readonly statusOf: (run: Run) => VendorAuth;
  /** The version in what `--version` prints. */
  readonly versionOf: (stdout: string) => string | undefined;
};

const CLAUDE: Vendor = {
  command: "claude",
  config: [".claude", "settings.json"],
  readEndpoint: readClaudeEndpoint,
  status: ["auth", "status", "--json"],
  statusOf: (result) => parseClaudeStatus(result.exitCode, result.stdout),
  versionOf: parseVersion,
};
const CODEX: Vendor = {
  command: "codex",
  config: [".codex", "config.toml"],
  readEndpoint: readCodexEndpoint,
  status: ["login", "status"],
  statusOf: (result) => parseCodexStatus(result.exitCode, result.output),
  versionOf: parseCodexVersion,
};

const SYSTEM_DIRECTORIES = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

type Context = {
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
type Search = Pick<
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
const onNodePath = (context: Search, command: string) => {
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
const locate = Effect.fn("VendorCli.locate")(function* (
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

const NO_ENDPOINT: EndpointReading = { kind: "none" };
const UNREADABLE: EndpointReading = { kind: "unreadable" };

/** A missing config means the vendor's own sign-in; one Maia cannot read reads as unknown. */
const readEndpoint = (
  context: Context,
  vendor: Vendor,
): Effect.Effect<EndpointReading> => {
  if (context.home === undefined) return Effect.succeed(NO_ENDPOINT);
  const path = join(context.home, ...vendor.config);
  return context.fileSystem.exists(path).pipe(
    Effect.flatMap((exists) =>
      exists
        ? Effect.map(
            readCliConfigFile(path),
            Option.match({
              onNone: () => UNREADABLE,
              onSome: vendor.readEndpoint,
            }),
          )
        : Effect.succeed(NO_ENDPOINT),
    ),
    Effect.orElseSucceed(() => UNREADABLE),
  );
};

const signInWith = (
  signIn: VendorAuth,
  reading: EndpointReading,
): Pick<VendorCliProbe, "accountKind" | "auth" | "endpoint"> => {
  if (reading.kind === "endpoint")
    return {
      ...signIn,
      auth: "custom-endpoint",
      endpoint: reading.endpoint,
    };
  return reading.kind === "unreadable" ? { auth: "unknown" } : signIn;
};

const parsedVersion = (vendor: Vendor, version: Option.Option<Run>) =>
  Option.flatMap(version, (result) =>
    Option.fromNullishOr(
      result.exitCode === 0 ? vendor.versionOf(result.stdout) : undefined,
    ),
  );

/** Whether `path` itself is a regular file, never a symlink to one. */
const isRegularFile = (context: Context, path: string) =>
  context.fileSystem.lstat(path).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

/**
 * The version `--version` of the Codex at `path` prints, within the deadline.
 * A symlink at `path` reads as none and never runs: the plan vouched for the
 * file at `path`, not for what a link names.
 */
const codexVersionAt = (context: Context, path: string) =>
  Effect.flatMap(isRegularFile(context, path), (regular) =>
    regular
      ? Effect.map(run(context, path, ["--version"]), (version) =>
          parsedVersion(CODEX, version),
        )
      : Effect.succeed(Option.none<string>()),
  );

const versionOf = (vendor: Vendor, version: Option.Option<Run>) =>
  Option.match(parsedVersion(vendor, version), {
    onNone: () => ({}),
    onSome: (value) => ({ version: value }),
  });

/**
 * One render in its own temporary home holding the sentinel Skill and nothing
 * else: no user configuration, Skills or sign-in, and the home folder of the
 * person running the Node is never read or written.
 */
const renderPrompt = (
  context: Context,
  path: string,
  render: { readonly home: string; readonly overrides: readonly string[] },
) =>
  Effect.gen(function* () {
    const { home, overrides } = render;
    const codexHome = join(home, ".codex");
    const skill = join(codexHome, "skills", SENTINEL_SKILL_NAME);
    yield* context.fileSystem.makeDirectory(skill, { recursive: true });
    yield* context.fileSystem.writeFileString(
      join(skill, "SKILL.md"),
      SENTINEL_SKILL,
    );
    const isolated: Context = {
      ...context,
      environment: {
        ...context.environment,
        ["CODEX_HOME"]: codexHome,
        ["HOME"]: home,
      },
      home,
    };
    return yield* run(isolated, path, [
      ...PROMPT_INPUT_ARGUMENTS,
      ...overrides,
    ]);
  });

/**
 * Whether Codex still honours the keys that cut a worker's prompt: a control
 * render without them and a worker render with them, side by side.
 */
const checkWorkerPrompt = (
  context: Context,
  path: string,
): Effect.Effect<WorkerPromptCheck> =>
  Effect.gen(function* () {
    const root = yield* context.fileSystem.makeTempDirectoryScoped({
      prefix: "maia-codex-prompt-",
    });
    const [control, worker] = yield* Effect.all(
      [
        renderPrompt(context, path, {
          home: join(root, "control"),
          overrides: [],
        }),
        renderPrompt(context, path, {
          home: join(root, "worker"),
          overrides: context.codexWorkerPromptArguments,
        }),
      ],
      { concurrency: "unbounded" },
    );
    return judgeWorkerPrompt(control, worker);
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed((): WorkerPromptCheck => "inconclusive"),
  );

type ProbeTarget = {
  readonly found: { readonly onNodePath: boolean; readonly path: string };
  readonly options: DetectOptions;
};

const versionOnly = Effect.fn("VendorCli.versionOnly")(function* (
  context: Context,
  vendor: Vendor,
  found: ProbeTarget["found"],
) {
  const version = yield* run(context, found.path, ["--version"]);
  return {
    auth: "unknown",
    binary: { found: true, ...found, ...versionOf(vendor, version) },
  } satisfies VendorCliProbe;
});

const probeBinary = Effect.fn("VendorCli.probeBinary")(function* (
  context: Context,
  vendor: Vendor,
  { found, options }: ProbeTarget,
) {
  const [version, status, endpoint, workerPrompt] = yield* Effect.all(
    [
      run(context, found.path, ["--version"]),
      run(context, found.path, vendor.status),
      readEndpoint(context, vendor),
      vendor.command === "codex" && options.workerPrompt !== false
        ? Effect.map(checkWorkerPrompt(context, found.path), Option.some)
        : Effect.succeedNone,
    ],
    { concurrency: "unbounded" },
  );
  const signIn = Option.match(status, {
    onNone: (): VendorAuth => ({ auth: "unknown" }),
    onSome: vendor.statusOf,
  });
  return {
    ...signInWith(signIn, endpoint),
    binary: { found: true, ...found, ...versionOf(vendor, version) },
    ...Option.match(workerPrompt, {
      onNone: () => ({}),
      onSome: (value) => ({ workerPrompt: value }),
    }),
  } satisfies VendorCliProbe;
});

const detectWith = (context: Context) =>
  Effect.fn("VendorCli.detect")(function* (
    executor: ConnectionExecutor,
    options: DetectOptions = {},
  ) {
    const vendor = executor === EXECUTOR_IDS.claudeCode ? CLAUDE : CODEX;
    const found = yield* locate(context, vendor.command);
    if (Option.isNone(found))
      return { auth: "unknown", binary: { found: false } } as const;
    return yield* options.versionOnly === true
      ? versionOnly(context, vendor, found.value)
      : probeBinary(context, vendor, { found: found.value, options });
  });

/** What `maia --version` at `path` says against the Node's own version. */
const sessionCliState = (
  path: string,
  nodeVersion: string,
  result: Option.Option<Run>,
): SessionCli => {
  if (Option.isNone(result) || result.value.exitCode !== 0)
    return { path, state: "broken" };
  const version = parseVersion(result.value.stdout);
  if (version === nodeVersion) return { path, state: "ok" };
  return {
    nodeVersion,
    path,
    state: "mismatched",
    ...(version === undefined ? {} : { version }),
  };
};

/**
 * The first maia on the Node's PATH, the one a Session's shell runs, and
 * whether `maia --version` with a Session's variables succeeds and prints
 * the Node's own version.
 */
const sessionCliWith = (context: Context, nodeVersion: string) =>
  Effect.fn("VendorCli.sessionCli")(function* () {
    const found = yield* onNodePath(context, "maia");
    if (Option.isNone(found)) return { state: "missing" } satisfies SessionCli;
    return sessionCliState(
      found.value,
      nodeVersion,
      yield* run(context, found.value, ["--version"]),
    );
  });

export const inheritedEnvironment = (
  environment: VendorCliInput["environment"],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    INHERITED_KEYS.flatMap((key) => {
      const value = environment[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );

type CachedDigest = { readonly key: string; readonly sha256: string };

/** Hashes the file a path runs (symbolic links followed), streaming it. */
const hashFile = (context: Context, path: string) =>
  context.fileSystem.stream(path).pipe(
    Stream.runFold(
      () => createHash("sha256"),
      (hash, chunk: Uint8Array) => hash.update(chunk),
    ),
    Effect.map((hash) => hash.digest("hex")),
  );

const sha256With =
  (context: Context, cache: Ref.Ref<ReadonlyMap<string, CachedDigest>>) =>
  (path: string): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* () {
      const info = yield* context.fileSystem.stat(path);
      const key = [
        Option.getOrElse(info.ino, () => -1),
        info.dev,
        String(info.size),
        Option.match(info.mtime, {
          onNone: () => "",
          onSome: (date) => date.toISOString(),
        }),
      ].join(":");
      const cached = (yield* Ref.get(cache)).get(path);
      if (cached?.key === key) return Option.some(cached.sha256);
      const sha256 = yield* hashFile(context, path);
      const entry: readonly [string, CachedDigest] = [path, { key, sha256 }];
      yield* Ref.update(
        cache,
        (current) => new Map([...current, entry].slice(-MAX_DIGESTS)),
      );
      return Option.some(sha256);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

const locatePiWith = (context: Search) => () =>
  Effect.map(
    locate(context, EXECUTOR_IDS.pi),
    Option.match({
      onNone: (): DetectedExecutor["binary"] => ({ found: false }),
      onSome: (found): DetectedExecutor["binary"] => ({
        found: true,
        ...found,
      }),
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
      codexWorkerPromptArguments: input.codexWorkerPromptArguments,
      environment: inheritedEnvironment(input.environment),
      fileSystem: yield* FileSystem.FileSystem,
      ...(home === undefined || home === "" ? {} : { home }),
      path: input.environment.PATH ?? "",
      spawner: yield* ChildProcessSpawner,
      systemDirectories: input.systemDirectories ?? SYSTEM_DIRECTORIES,
      timeout: input.timeout ?? DEFAULT_TIMEOUT,
    };
    const read = (yield* Semaphore.make(2)).withPermits(1);
    const detect = detectWith(context);
    const cache = yield* Ref.make<ReadonlyMap<string, CachedDigest>>(new Map());
    return {
      codexVersion: (path) => read(codexVersionAt(context, path)),
      detect: (executor, options) => read(detect(executor, options)),
      locatePi: locatePiWith(context),
      sessionCli: () => read(sessionCliWith(context, input.maiaVersion)()),
      sha256: sha256With(context, cache),
    };
  });
