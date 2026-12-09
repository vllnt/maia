import { join } from "node:path";

import { type ConnectionExecutor, EXECUTOR_IDS } from "@maiaos/protocol";
import {
  Duration,
  Effect,
  FileSystem,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { parseHarnessSearchPath } from "../../harness/installed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The public registry; a person's own npm config never redirects an install. */
export const NPM_REGISTRY = "https://registry.npmjs.org";
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** Below the SDK's 15 s preview deadline, so the Node answers first. */
const VIEW_TIMEOUT = Duration.seconds(10);
/** Below the SDK's `HARNESS_CHANGE_DEADLINE_MS`, with room for the approval after it. */
const INSTALL_TIMEOUT = Duration.minutes(5);

export type NpmInstall = {
  /** An unattended change runs no package's install script. */
  readonly ignoreScripts?: true;
  readonly package: string;
  readonly prefix: string;
  readonly version: string;
};

/** Holds the CLI's one permit while the effect runs. */
export type ChangeLock = (
  executor: ConnectionExecutor,
) => <TValue, TError, TContext>(
  effect: Effect.Effect<TValue, TError, TContext>,
) => Effect.Effect<TValue, TError, TContext>;

/**
 * One permit per CLI, made once for each Node, so a person's confirmation
 * and the automatic update never run npm into one folder at once.
 */
export const makeChangeLock: Effect.Effect<ChangeLock> = Effect.gen(
  function* () {
    const claude = yield* Semaphore.make(1);
    const codex = yield* Semaphore.make(1);
    return (executor) =>
      (executor === EXECUTOR_IDS.claudeCode ? claude : codex).withPermit;
  },
);

/**
 * The machine facts an install or update needs, and the two npm commands
 * the Node runs. Each npm run gets a fresh, empty home of its own, so no
 * package script and no npm cache reaches the person's home, their CLI
 * configs included.
 */
export type HarnessInstallerService = {
  /** Runs one change of a CLI at a time on this machine. */
  readonly exclusive: ChangeLock;
  /** The Node's own home; none where the Node runs without one. */
  readonly home?: string;
  readonly install: (
    input: NpmInstall,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The npm on the Node's PATH; none where the machine has no npm. */
  readonly npm: Effect.Effect<Option.Option<string>>;
  /** The Node's PATH folders, in order. */
  readonly pathDirectories: readonly string[];
  readonly realPath: (path: string) => Effect.Effect<Option.Option<string>>;
  /** Each release's publish time, as the registry's `time` map names it. */
  readonly releaseTimes: (
    name: string,
  ) => Effect.Effect<Readonly<Record<string, string>>, NodeRuntimeError>;
  readonly writable: (path: string) => Effect.Effect<boolean>;
};

/**
 * The npm arguments of one install, also shown to the person in full. A
 * change a person confirms runs the vendor's own install scripts, as its
 * documented install runs them: Claude Code's links its platform binary over
 * a placeholder that prints an error and exits. They run in npm's empty
 * home, never the person's. An unattended change runs none.
 */
export const npmInstallArguments = (input: NpmInstall): readonly string[] => [
  "install",
  "--global",
  "--prefix",
  input.prefix,
  "--registry",
  NPM_REGISTRY,
  "--no-audit",
  "--no-fund",
  ...(input.ignoreScripts === true ? ["--ignore-scripts"] : []),
  `${input.package}@${input.version}`,
];

const decodeTimes = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const bounded = (stream: Stream.Stream<Uint8Array, unknown>) =>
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

type Context = {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: string;
  readonly spawner: ChildProcessSpawner["Service"];
};

type NpmRun = {
  readonly argv: readonly string[];
  /** An install that stops may have written part of a release; a read changes nothing. */
  readonly install: boolean;
  readonly npm: string;
  readonly timeout: Duration.Input;
  readonly what: string;
};

const failed = ({ install, what }: Pick<NpmRun, "install" | "what">) =>
  install
    ? makeNodeRuntimeError(
        "outcome_unknown",
        `npm could not ${what}; preview again to see what is installed now.`,
        true,
      )
    : makeNodeRuntimeError(
        "transport_failed",
        `npm could not ${what}; nothing changed on this machine.`,
        true,
      );

/**
 * npm's whole environment: the Node's PATH and an empty home of its own.
 * Both npm config files sit in that home; npm would otherwise read the
 * global one from the install prefix, the person's own folder.
 */
export const npmEnvironment = (path: string, home: string) => ({
  ["HOME"]: home,
  ["npm_config_cache"]: join(home, "npm-cache"),
  ["npm_config_globalconfig"]: join(home, "npm-globalrc"),
  ["npm_config_update_notifier"]: "false",
  ["npm_config_userconfig"]: join(home, "npmrc"),
  ["PATH"]: path,
  ["XDG_CACHE_HOME"]: join(home, "cache"),
  ["XDG_CONFIG_HOME"]: join(home, "config"),
  ["XDG_DATA_HOME"]: join(home, "data"),
});

const spawnNpm = (context: Context, run: NpmRun) =>
  Effect.gen(function* () {
    const home = yield* context.fileSystem.makeTempDirectoryScoped({
      prefix: "maia-npm-",
    });
    const handle = yield* context.spawner.spawn(
      ChildProcess.make(run.npm, [...run.argv], {
        cwd: home,
        env: npmEnvironment(context.path, home),
        extendEnv: false,
        forceKillAfter: Duration.seconds(2),
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      }),
    );
    const [stdout, , exitCode] = yield* Effect.all(
      [bounded(handle.stdout), bounded(handle.stderr), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return { exitCode: Number(exitCode), stdout };
  });

/** One npm run; a timeout, a spawn failure or a non-zero exit fails it. */
const runNpm = (
  context: Context,
  run: NpmRun,
): Effect.Effect<string, NodeRuntimeError> =>
  spawnNpm(context, run).pipe(
    Effect.scoped,
    Effect.timeoutOption(run.timeout),
    Effect.mapError(() => failed(run)),
    Effect.flatMap((ran) =>
      Option.isSome(ran) && ran.value.exitCode === 0
        ? Effect.succeed(ran.value.stdout)
        : Effect.fail(failed(run)),
    ),
  );

const findNpm = (context: Context, directories: readonly string[]) =>
  Effect.findFirst(directories, (directory) =>
    context.fileSystem.access(join(directory, "npm"), { ok: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ),
  ).pipe(Effect.map(Option.map((directory) => join(directory, "npm"))));

const noNpm = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "This machine has no npm on the Node's PATH.",
  );

type WithNpm = (
  run: Omit<NpmRun, "npm">,
) => Effect.Effect<string, NodeRuntimeError>;

const withNpm =
  (context: Context, npm: Effect.Effect<Option.Option<string>>): WithNpm =>
  (run) =>
    Effect.flatMap(
      npm,
      Option.match({
        onNone: () => Effect.fail(noNpm()),
        onSome: (path) => runNpm(context, { ...run, npm: path }),
      }),
    );

const readReleaseTimes = (run: WithNpm, name: string) => {
  const what = `read the releases of ${name}`;
  return run({
    argv: ["view", name, "time", "--json", "--registry", NPM_REGISTRY],
    install: false,
    timeout: VIEW_TIMEOUT,
    what,
  }).pipe(
    Effect.flatMap((stdout) =>
      decodeTimes(stdout).pipe(
        Effect.mapError(() => failed({ install: false, what })),
      ),
    ),
  );
};

const npmCommands = (
  run: WithNpm,
): Pick<HarnessInstallerService, "install" | "releaseTimes"> => ({
  install: (input) =>
    Effect.asVoid(
      run({
        argv: npmInstallArguments(input),
        install: true,
        timeout: INSTALL_TIMEOUT,
        what: `install ${input.package}@${input.version}`,
      }),
    ),
  releaseTimes: (name) => readReleaseTimes(run, name),
});

const fileFacts = (
  fileSystem: FileSystem.FileSystem,
): Pick<HarnessInstallerService, "realPath" | "writable"> => ({
  realPath: (target) => Effect.option(fileSystem.realPath(target)),
  writable: (target) =>
    fileSystem.access(target, { writable: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ),
});

/** The installer over the Node's own environment: its home and PATH alone. */
export const makeHarnessInstaller = (
  environment: Readonly<Record<string, string | undefined>>,
): Effect.Effect<
  HarnessInstallerService,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const path = environment.PATH ?? "";
    const search = parseHarnessSearchPath(path);
    const pathDirectories = search.state === "valid" ? search.directories : [];
    const fileSystem = yield* FileSystem.FileSystem;
    const context: Context = {
      fileSystem,
      path,
      spawner: yield* ChildProcessSpawner,
    };
    const npm = findNpm(context, pathDirectories);
    const home = environment.HOME;
    return {
      exclusive: yield* makeChangeLock,
      ...(home === undefined || home === "" ? {} : { home }),
      ...npmCommands(withNpm(context, npm)),
      ...fileFacts(fileSystem),
      npm,
      pathDirectories,
    };
  });
