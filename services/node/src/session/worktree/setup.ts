import { homedir, userInfo } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect, type FileSystem, Option, type Scope, Stream } from "effect";

import { canonicalJson, hash } from "../../canonical-json/index.js";
import {
  readUserNamespaces,
  type UserNamespaceSources,
} from "../../harness/sandbox-host/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  BUBBLEWRAP_PATH,
  BUBBLEWRAP_SANDBOX_FLAGS,
  type ManagedProcess,
  type ManagedProcessExit,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";

import {
  digestRegularFile,
  isExecutableFile,
  isInside,
  pathKind,
} from "./files/index.js";
import { sessionWorktreePolicy } from "./policy.js";

/** Which of the Project's scripts a command is: it names the script in refusals. */
export type ProjectScriptRole = "dev" | "setup" | "teardown";

/** The verified worktree a Project setup command runs in. */
export type SetupWorktree = {
  readonly gitCommonDevice: bigint;
  readonly gitCommonDirectory: string;
  readonly gitCommonInode: bigint;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
  readonly rootPath: string;
  readonly workspaceId: string;
};

export type SessionWorktreeSetupInput = {
  readonly command: readonly string[];
  /** The start command the setup belongs to. */
  readonly commandId: string;
  /** Variables the command gets beside the Node's own, such as the port a dev server listens on. */
  readonly environment?: Readonly<Record<string, string>>;
  /**
   * Whether the command may read the repository's Git directory: not when its
   * configuration holds a credential, such as a remote URL with a token.
   */
  readonly gitCommonReadable: boolean;
  /** Runs once the command's process exists; a setup that fails earlier ran nothing. */
  readonly onSpawn: Effect.Effect<void>;
  /** Mounts the worktree without write access, for a script that decides and changes nothing. */
  readonly readOnlyWorktree?: boolean;
  /** The script a refusal names; setup when absent. */
  readonly role?: ProjectScriptRole;
  readonly temporaryDirectory: string;
  /** Stops the command sooner than the setup limit. */
  readonly wallTimeMilliseconds?: number;
  readonly worktree: SetupWorktree;
};

/** What the setup command launches: a program and its arguments. */
export type SetupLaunch = {
  readonly arguments_: readonly string[];
  readonly executable: string;
  /** Bubblewrap at its one path runs its own sandbox, which Landlock's write rules would break. */
  readonly filesystem?: "vendor-sandbox";
};

/**
 * How a setup command gets confined before it launches: the answer is the
 * program that runs the command, or a refusal when nothing can confine it.
 */
export type SetupContainment = (
  launch: SetupLaunch & {
    /** The repository's common Git directory, which its worktrees keep their history in. */
    readonly gitCommonDirectory: string;
    /** Whether the command may read that directory; when not, it sees an empty one. */
    readonly gitCommonReadable: boolean;
    readonly readOnlyWorktree?: boolean;
    readonly temporaryDirectory: string;
    readonly worktreeRoot: string;
  },
) => Effect.Effect<SetupLaunch, NodeRuntimeError>;

export type SessionWorktreeSetupRunnerInput = {
  readonly contain: SetupContainment;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
};

/**
 * Runs a Project's setup command in a new worktree as a managed execution
 * command. A Node passes a runner where its process manager admits Project
 * commands; everywhere else setup fails closed.
 */
export type SessionWorktreeSetupRunner = (
  input: SessionWorktreeSetupInput,
) => Effect.Effect<void, NodeRuntimeError>;

/**
 * The one contained script runner: it resolves and confines a command, runs it
 * under the Node's process manager and answers how it exited. Project setup
 * and a routine's precheck both run through it.
 */
export type ContainedScriptRunner = (
  input: SessionWorktreeSetupInput,
) => Effect.Effect<ManagedProcessExit, NodeRuntimeError>;

const setupFailed = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const INHERITED_KEYS = ["LANG", "LC_ALL", "PATH", "USER"] as const;

/** The scratch folder is also HOME, so a tool's caches land there and not in the Node's own home. */
const setupEnvironment = (
  base: Readonly<NodeJS.ProcessEnv>,
  temporaryDirectory: string,
): NodeJS.ProcessEnv =>
  Object.fromEntries([
    ...INHERITED_KEYS.flatMap((key) => {
      const value = base[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
    ["HOME", temporaryDirectory],
    ["TMPDIR", temporaryDirectory],
  ]);

const executableOrNone = (real: string): Effect.Effect<Option.Option<string>> =>
  isExecutableFile(real).pipe(
    Effect.map((executable) =>
      executable ? Option.some(real) : Option.none<string>(),
    ),
  );

const realExecutable = (
  fileSystem: FileSystem.FileSystem,
  candidate: string,
): Effect.Effect<Option.Option<string>> =>
  fileSystem.realPath(candidate).pipe(
    Effect.matchEffect({
      onFailure: () => Effect.succeed(Option.none<string>()),
      onSuccess: executableOrNone,
    }),
  );

const firstOnPath = (
  fileSystem: FileSystem.FileSystem,
  folders: readonly string[],
  name: string,
): Effect.Effect<Option.Option<string>> => {
  const [folder, ...rest] = folders;
  if (folder === undefined) return Effect.succeed(Option.none());
  return realExecutable(fileSystem, join(folder, name)).pipe(
    Effect.flatMap((found) =>
      Option.isSome(found)
        ? Effect.succeed(found)
        : firstOnPath(fileSystem, rest, name),
    ),
  );
};

/**
 * Resolves the setup executable: an absolute path, a path inside the
 * worktree, or a bare name on the Node's PATH; never a relative path that
 * leaves the worktree.
 */
export const resolveSetupExecutable = (
  fileSystem: FileSystem.FileSystem,
  input: {
    readonly name: string;
    readonly pathValue?: string;
    readonly worktreeRoot: string;
  },
): Effect.Effect<Option.Option<string>> => {
  if (isAbsolute(input.name)) return realExecutable(fileSystem, input.name);
  if (input.name.includes("/"))
    return realExecutable(
      fileSystem,
      resolve(input.worktreeRoot, input.name),
    ).pipe(
      Effect.map(Option.filter((real) => isInside(input.worktreeRoot, real))),
    );
  return firstOnPath(
    fileSystem,
    (input.pathValue ?? "")
      .split(delimiter)
      .filter((folder) => isAbsolute(folder)),
    input.name,
  );
};

/** The Node drains the output and keeps none: a setup may print what it reads. */
const drainOutput = (process_: ManagedProcess) =>
  Stream.runDrain(
    process_.standardOutput.pipe(Stream.merge(process_.standardError)),
  );

const runManaged = Effect.fn("SessionWorktree.runSetup")(function* (
  manager: ProcessResourceManagerService,
  request: ProcessResourceLaunchRequest,
  onSpawn: Effect.Effect<void>,
) {
  const process_ = yield* manager.spawn(request);
  yield* onSpawn;
  if (process_.control !== "process")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The setup command received an invalid control authority.",
      ),
    );
  const [, exit] = yield* Effect.all([drainOutput(process_), process_.exit], {
    concurrency: 2,
  });
  const cleanup = yield* process_.terminate;
  return { cleanup, exit } as const;
});

/** A dev server serves until its Session stops it, within its own ceiling. */
const ceilingOf = (input: SessionWorktreeSetupInput): number =>
  input.role === "dev"
    ? sessionWorktreePolicy.devWallTimeMilliseconds
    : sessionWorktreePolicy.setupWallTimeMilliseconds;

/** A shorter limit the caller asks for, never a longer one than the script's ceiling. */
const wallTimeOf = (input: SessionWorktreeSetupInput): number =>
  Math.min(input.wallTimeMilliseconds ?? ceilingOf(input), ceilingOf(input));

const setupLimits = (input: SessionWorktreeSetupInput) =>
  ({
    maximumCpuTimeMilliseconds:
      input.role === "dev"
        ? sessionWorktreePolicy.devWallTimeMilliseconds
        : sessionWorktreePolicy.setupCpuTimeMilliseconds,
    maximumMemoryBytes: sessionWorktreePolicy.setupMemoryBytes,
    maximumProcessCount: sessionWorktreePolicy.setupProcessCount,
    maximumWallTimeMilliseconds: wallTimeOf(input),
  }) as const;

const setupStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

/** The verified worktree identity the process manager checks before launch. */
const repositoryAuthority = (worktree: SetupWorktree) => ({
  gitCommonDevice: worktree.gitCommonDevice.toString(),
  gitCommonDirectory: worktree.gitCommonDirectory,
  gitCommonInode: worktree.gitCommonInode.toString(),
  rootDevice: worktree.rootDevice.toString(),
  rootInode: worktree.rootInode.toString(),
  rootPath: worktree.rootPath,
});

const launchRequest = (
  input: SessionWorktreeSetupInput,
  launch: SetupLaunch,
  environment: NodeJS.ProcessEnv,
): ProcessResourceLaunchRequest => ({
  arguments_: launch.arguments_,
  environment,
  executable: launch.executable,
  ...(launch.filesystem === undefined ? {} : { filesystem: launch.filesystem }),
  limits: setupLimits(input),
  owner: {
    commandId: input.commandId,
    kind: "execution-command",
    workspaceId: input.worktree.workspaceId,
  },
  repositoryAuthority: repositoryAuthority(input.worktree),
  standardInput: "ignore",
  streamLimits: setupStreamLimits,
  workingDirectory: input.worktree.rootPath,
});

const succeeded = (exit: ManagedProcessExit): boolean =>
  exit.state === "exited" && exit.code === 0 && typeof exit.signal !== "string";

const roleOf = (setup: SessionWorktreeSetupInput): ProjectScriptRole =>
  setup.role ?? "setup";

const reportFailure = (
  setup: SessionWorktreeSetupInput,
  exit: ManagedProcessExit,
) =>
  Effect.logWarning(
    `maia.node.session_worktree_${roleOf(setup)}_failed`,
    new Map<string, unknown>([
      ["exit", exit.state === "exited" ? String(exit.code) : exit.state],
      ["workspaceId", setup.worktree.workspaceId],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        setupFailed(
          exit.state === "exited"
            ? `The Project ${roleOf(setup)} command exited with code ${String(exit.code)}.`
            : `The Project ${roleOf(setup)} command did not finish.`,
        ),
      ),
    ),
  );

/**
 * Where the Node keeps its own files: its state, its runtime folder (the
 * credential and the socket) and its observability folder, one per profile.
 * The folders can sit apart, and under any `TMPDIR` or `XDG_*` folder the
 * environment names. Each sits in a root that also holds the other profiles'
 * folders and, for the runtime, the Sessions' temp folders and sockets.
 */
export type NodePrivatePaths = {
  readonly observabilityPath: string;
  readonly runtimeDirectory: string;
  readonly stateDirectory: string;
};

/**
 * The folders a setup command must not see: the OS user's home, where the
 * user's credentials, keys and tool state live, and the Node's own folders
 * with the roots that hold them. A profile folder stays named too, for a root
 * that is the file system root, which a mask cannot cover.
 */
export const setupHiddenFolders = (
  paths: NodePrivatePaths,
): readonly string[] => {
  const homes = [homedir()];
  try {
    homes.push(userInfo().homedir);
  } catch {
    // A user without an account entry has the home the environment names.
  }
  return [
    ...new Set([
      ...homes,
      ...[
        paths.stateDirectory,
        paths.runtimeDirectory,
        dirname(paths.observabilityPath),
      ].flatMap((folder) => [folder, dirname(folder)]),
    ]),
  ];
};

/** The folders that exist and are not the root, without those inside another: a mask over one covers the rest. */
const foldersToHide = (
  fileSystem: FileSystem.FileSystem,
  folders: readonly string[],
): Effect.Effect<readonly string[]> =>
  Effect.forEach(folders, (folder) =>
    fileSystem.realPath(folder).pipe(
      Effect.map(Option.some),
      Effect.catch(() => Effect.succeed(Option.none<string>())),
    ),
  ).pipe(
    Effect.map((real) => {
      const found = [
        ...new Set(real.flatMap(Option.toArray).filter((path) => path !== "/")),
      ];
      return found.filter(
        (path) =>
          !found.some((other) => other !== path && isInside(other, path)),
      );
    }),
  );

/**
 * Bubblewrap flags, in mount order: the isolation and the view, then the
 * `hidden` folders and the scratch folder, empty and in memory, so the command
 * reads nothing of the user's home or the Node's private files and its scratch
 * vanishes with it. The worktree comes back writable, and the repository's Git
 * directory comes back write-protected so the command cannot commit, or empty
 * and write-protected when the command may not read it (the file system is
 * readable, so the directory needs a mask of its own, laid after the worktree
 * so the mask also covers a Git directory inside the worktree, as in a main
 * checkout).
 * The command shares the network and the Node's abstract sockets, such as
 * X11's; the vendor sandbox work (S47b) owns both.
 */
const bubblewrapFlags = (
  launch: {
    readonly gitCommonDirectory: string;
    readonly gitCommonReadable: boolean;
    readonly readOnlyWorktree?: boolean;
    readonly temporaryDirectory: string;
    readonly worktreeRoot: string;
  },
  hidden: readonly string[],
): readonly string[] => [
  ...BUBBLEWRAP_SANDBOX_FLAGS,
  ...hidden.flatMap((folder) => ["--tmpfs", folder]),
  "--tmpfs",
  launch.temporaryDirectory,
  launch.readOnlyWorktree === true ? "--ro-bind" : "--bind",
  launch.worktreeRoot,
  launch.worktreeRoot,
  ...(launch.gitCommonReadable
    ? ["--ro-bind", launch.gitCommonDirectory, launch.gitCommonDirectory]
    : [
        "--tmpfs",
        launch.gitCommonDirectory,
        "--remount-ro",
        launch.gitCommonDirectory,
      ]),
  "--chdir",
  launch.worktreeRoot,
  "--",
];

const bubblewrapMissing = (path: string) =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.bubblewrap,
    `The Project setup command runs in a bubblewrap sandbox, and ${path} is not a regular executable file: install the bubblewrap package, then retry.`,
  );

const bubblewrapUntrusted = (path: string) =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.bubblewrap,
    `The Project setup command runs in a bubblewrap sandbox, and ${path} is not owned by root, or a group or another user can write it: install the bubblewrap package from the system's packages, then retry.`,
  );

const userNamespacesRestricted = () =>
  makeNodeRuntimeError(
    EXECUTOR_HOST_ERROR_CODES.userNamespaces,
    "The Project setup command runs in a bubblewrap sandbox, which needs a user namespace, and kernel.apparmor_restrict_unprivileged_userns is 1 with no AppArmor profile for bwrap loaded: set that sysctl to 0, or load the bwrap-userns-restrict profile, then retry. The owner applies the fix; Maia never changes the host.",
  );

/** What the host must give a contained script; tests point each part at a fixture. */
export type BubblewrapHost = {
  /** The user that must own bubblewrap: root on a Node, the test's own user for a stand-in. */
  readonly bwrapOwner?: number;
  /** Where bubblewrap is; a test names a stand-in, a Node never does. */
  readonly bwrapPath?: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly userNamespaces?: UserNamespaceSources;
};

/**
 * Whether this host can run a contained script, read without running
 * anything: a regular executable file at `/usr/bin/bwrap`, not a link, that
 * root owns and nobody else can write, and user namespaces that kernel and
 * AppArmor leave to bubblewrap. Answers that path, or the refusal that names
 * what is missing; macOS has no bubblewrap, so it always refuses.
 */
export const bubblewrapReady = Effect.fn("SessionWorktree.bubblewrapReady")(
  function* (host: BubblewrapHost) {
    const path = host.bwrapPath ?? BUBBLEWRAP_PATH;
    const real = yield* realExecutable(host.fileSystem, path);
    if (Option.getOrUndefined(real) !== path)
      return yield* Effect.fail(bubblewrapMissing(path));
    const info = yield* host.fileSystem
      .stat(path)
      .pipe(Effect.mapError(() => bubblewrapMissing(path)));
    if (
      Option.getOrUndefined(info.uid) !== (host.bwrapOwner ?? 0) ||
      (info.mode & 0o022) !== 0
    )
      return yield* Effect.fail(bubblewrapUntrusted(path));
    const namespaces = yield* readUserNamespaces(
      host.fileSystem,
      host.userNamespaces,
    );
    if (namespaces === "restricted")
      return yield* Effect.fail(userNamespacesRestricted());
    return path;
  },
);

type BubblewrapInput = BubblewrapHost & {
  readonly hidden: readonly string[];
};

/**
 * The launch that runs the command under the `bwrap` executable. Bubblewrap
 * at its one path asks for its own filesystem sandbox; a stand-in a test
 * names keeps the process host's rules.
 */
const bubblewrapLaunch = (
  executable: string,
  launch: Parameters<SetupContainment>[0],
  hidden: readonly string[],
): SetupLaunch => ({
  arguments_: [
    ...bubblewrapFlags(launch, hidden),
    launch.executable,
    ...launch.arguments_,
  ],
  executable,
  ...(executable === BUBBLEWRAP_PATH
    ? { filesystem: "vendor-sandbox" as const }
    : {}),
});

/**
 * Runs the setup command inside the bubblewrap at `/usr/bin/bwrap` once
 * `bubblewrapReady` admits this host; otherwise the command never starts and
 * the refusal names the cause. `hidden` names the folders the command cannot
 * see.
 */
export const bubblewrapContainment =
  ({ hidden, ...host }: BubblewrapInput): SetupContainment =>
  (launch) =>
    Effect.all([
      bubblewrapReady(host),
      foldersToHide(host.fileSystem, hidden),
    ]).pipe(
      Effect.map(([executable, folders]) =>
        bubblewrapLaunch(executable, launch, folders),
      ),
    );

/** Ends the command at its wall-clock limit and fails the run. */
const stopAtTimeLimit = (milliseconds: number) =>
  Effect.timeoutOrElse({
    duration: milliseconds,
    orElse: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "deadline_exceeded",
          "The contained command ran past its time limit and the Node stopped it.",
        ),
      ),
  });

/** The setup command resolved and confined, or the refusal: nothing has started yet. */
const containedLaunch = Effect.fn("SessionWorktree.containedLaunch")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const pathValue = input.environment.PATH;
  const executable = yield* resolveSetupExecutable(input.fileSystem, {
    name: setup.command[0] ?? "",
    ...(pathValue === undefined ? {} : { pathValue }),
    worktreeRoot: setup.worktree.rootPath,
  });
  if (Option.isNone(executable))
    return yield* Effect.fail(
      setupFailed(`The Project ${roleOf(setup)} command was not found.`),
    );
  return yield* input.contain({
    arguments_: setup.command.slice(1),
    executable: executable.value,
    gitCommonDirectory: setup.worktree.gitCommonDirectory,
    gitCommonReadable: setup.gitCommonReadable,
    ...(setup.readOnlyWorktree === true ? { readOnlyWorktree: true } : {}),
    temporaryDirectory: setup.temporaryDirectory,
    worktreeRoot: setup.worktree.rootPath,
  });
});

const runContained = Effect.fn("SessionWorktree.runContained")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const launch = yield* containedLaunch(input, setup);
  const environment = {
    ...setupEnvironment(input.environment, setup.temporaryDirectory),
    ...setup.environment,
  };
  const managed = yield* Effect.scoped(
    runManaged(
      input.manager,
      launchRequest(setup, launch, environment),
      setup.onSpawn,
    ),
  ).pipe(stopAtTimeLimit(wallTimeOf(setup)));
  return managed.exit;
});

/**
 * The contained script runner over the Node's process manager. Of the Node's
 * environment, the locale, user and PATH pass on, with the scratch folder as
 * home, and nothing else. The Node stops the command at its time limit.
 */
export const makeContainedScriptRunner =
  (input: SessionWorktreeSetupRunnerInput): ContainedScriptRunner =>
  (setup) =>
    runContained(input, setup);

/** A command that keeps running: how it ends, once it does. */
export type ContainedProcess = {
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
};

/**
 * The contained script runner for a command that keeps running, such as a
 * dev server: it starts the command in the caller's scope, which stops the
 * command and its whole tree when it closes, and drains its output.
 */
export type ContainedServer = (
  input: SessionWorktreeSetupInput,
) => Effect.Effect<ContainedProcess, NodeRuntimeError, Scope.Scope>;

const serveContained = Effect.fn("SessionWorktree.serveContained")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const launch = yield* containedLaunch(input, setup);
  const environment = {
    ...setupEnvironment(input.environment, setup.temporaryDirectory),
    ...setup.environment,
  };
  const process_ = yield* input.manager.spawn(
    launchRequest(setup, launch, environment),
  );
  yield* setup.onSpawn;
  if (process_.control !== "process")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The dev command received an invalid control authority.",
      ),
    );
  yield* Effect.forkScoped(drainOutput(process_));
  return { exit: process_.exit } satisfies ContainedProcess;
});

/** The contained server over the Node's process manager, with the same environment rules as setup. */
export const makeContainedServer =
  (input: SessionWorktreeSetupRunnerInput): ContainedServer =>
  (setup) =>
    serveContained(input, setup);

/** The Project setup over the contained script runner: an exit other than 0 fails the setup. */
export const setupRunnerOver =
  (run: ContainedScriptRunner): SessionWorktreeSetupRunner =>
  (setup) =>
    run(setup).pipe(
      Effect.flatMap((exit) =>
        succeeded(exit) ? Effect.void : reportFailure(setup, exit),
      ),
    );

export const makeSessionWorktreeSetupRunner = (
  input: SessionWorktreeSetupRunnerInput,
): SessionWorktreeSetupRunner =>
  setupRunnerOver(makeContainedScriptRunner(input));

type BubblewrapRunnerInput = Omit<
  SessionWorktreeSetupRunnerInput,
  "contain"
> & {
  readonly nodePaths: NodePrivatePaths;
};

const inBubblewrap = (
  input: BubblewrapRunnerInput,
): SessionWorktreeSetupRunnerInput => ({
  ...input,
  contain: bubblewrapContainment({
    ...input,
    hidden: setupHiddenFolders(input.nodePaths),
  }),
});

/**
 * The runner a Node composes: every command runs inside bubblewrap, out of
 * sight of the user's home and the Node's own folders.
 */
export const makeBubblewrapScriptRunner = (
  input: BubblewrapRunnerInput,
): ContainedScriptRunner => makeContainedScriptRunner(inBubblewrap(input));

/** The dev server runner a Node composes, inside the same bubblewrap sandbox as setup. */
export const makeBubblewrapServer = (
  input: BubblewrapRunnerInput,
): ContainedServer => makeContainedServer(inBubblewrap(input));

/** A file the command names: the path as named, and the SHA-256 of the file it resolves to. */
type SetupFile = { readonly path: string; readonly sha256: string };

/** A Project's setup script as the worktree holds it: its command and the files it names. */
export type SetupScript = {
  readonly command: readonly string[];
  /** SHA-256 over the command and its files; a person confirms this value. */
  readonly digest: string;
  readonly files: readonly SetupFile[];
};

const WRAP_IT =
  'Put the commands in a script file in the worktree and name that file, for example ["/bin/sh", "scripts/setup.sh"].';

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const namesOutside = (reading: Reading, what: string): NodeRuntimeError =>
  refused(
    `The Project ${reading.role} command names ${JSON.stringify(reading.argument)}, ${what}. Name a file inside the worktree.`,
  );

const insideProc = (path: string): boolean =>
  path === "/proc" || path.startsWith("/proc/");

/** One command argument under review, with what a refusal needs to name it. */
type Reading = {
  readonly argument: string;
  readonly fileSystem: FileSystem.FileSystem;
  /** The command's first word: the program, which may be a system tool outside the worktree. */
  readonly program: boolean;
  readonly role: ProjectScriptRole;
  readonly root: string;
};

/**
 * The directory that holds a named path, resolved through every link, or none
 * when the directory does not exist (the argument then names nothing).
 */
const realFolder = (
  reading: Reading,
  folder: string,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  reading.fileSystem.realPath(folder).pipe(
    Effect.map(Option.some),
    Effect.catch(() =>
      pathKind(folder).pipe(
        Effect.flatMap((kind) =>
          kind === "missing"
            ? Effect.succeed(Option.none<string>())
            : Effect.fail(namesOutside(reading, "a path that leads nowhere")),
        ),
      ),
    ),
  );

/**
 * Where a link at `path` ends: inside the worktree, or the review fails. A
 * link into `/proc` fails too, because `/proc` shows the Node its own process
 * and the command its own.
 */
const linkEnd = (
  reading: Reading,
  path: string,
): Effect.Effect<string, NodeRuntimeError> =>
  reading.fileSystem.readLink(path).pipe(
    Effect.mapError(() => namesOutside(reading, "a link that cannot be read")),
    Effect.filterOrFail(
      (target) => !insideProc(resolve(dirname(path), target)),
      () => namesOutside(reading, "a link into /proc"),
    ),
    Effect.andThen(
      reading.fileSystem
        .realPath(path)
        .pipe(
          Effect.mapError(() =>
            namesOutside(reading, "a link that leads nowhere"),
          ),
        ),
    ),
    Effect.filterOrFail(
      (end) => isInside(reading.root, end),
      () => namesOutside(reading, "which resolves outside the worktree"),
    ),
  );

/**
 * The absolute path an argument names in the worktree. A path through `..` or
 * into `/proc` fails the review: the sandbox resolves such a path to something
 * other than what the Node reads.
 */
const namedPath = (
  reading: Reading,
): Effect.Effect<string, NodeRuntimeError> => {
  const { argument, role, root } = reading;
  if (argument.split("/").includes(".."))
    return Effect.fail(namesOutside(reading, "a path that goes through .."));
  const path = resolve(root, argument);
  return insideProc(path)
    ? Effect.fail(
        refused(
          `The Project ${role} command names ${JSON.stringify(argument)}, a /proc path: inside the sandbox the path is not the file the Node confirms. ${WRAP_IT}`,
        ),
      )
    : Effect.succeed(path);
};

/**
 * Fails when an argument after the program is an absolute path to a regular
 * file outside the worktree. The command would run or read that file, and the
 * digest covers none of it: a decoy in the worktree could stand in for it.
 */
const refuseFileOutside = (
  reading: Reading,
  named: string,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  reading.fileSystem.realPath(named).pipe(
    Effect.flatMap(pathKind),
    Effect.catch(() => Effect.succeed("missing" as const)),
    Effect.flatMap((kind) =>
      kind === "file"
        ? Effect.fail(
            namesOutside(
              reading,
              "a file outside the worktree, which a confirmation does not cover",
            ),
          )
        : Effect.succeed(Option.none<string>()),
    ),
  );

/**
 * The regular file a path names in the worktree, after its links, or none
 * when the path names no file (a flag, a word, a directory, a system tool by
 * its absolute path as the program). A path through a link that leaves the
 * worktree fails, and so does an absolute path to a file outside it that is
 * not the program.
 */
const resolvedFile = Effect.fn("SessionWorktree.resolvedFile")(function* (
  reading: Reading,
  path: string,
) {
  if (path === reading.root) return Option.none<string>();
  const folder = yield* realFolder(reading, dirname(path));
  if (Option.isNone(folder)) return Option.none<string>();
  if (!isInside(reading.root, folder.value)) {
    if (!isAbsolute(reading.argument))
      return yield* Effect.fail(
        namesOutside(reading, "a path through a link that leaves the worktree"),
      );
    return reading.program
      ? Option.none<string>()
      : yield* refuseFileOutside(reading, join(folder.value, basename(path)));
  }
  const named = join(folder.value, basename(path));
  const kind = yield* pathKind(named);
  if (kind !== "file" && kind !== "symlink") return Option.none<string>();
  const file = kind === "symlink" ? yield* linkEnd(reading, named) : named;
  // A link to a folder names no file.
  return (yield* pathKind(file)) === "file"
    ? Option.some(file)
    : Option.none<string>();
});

/** The file one command argument names inside the worktree, with the content it resolves to. */
const namedFile = Effect.fn("SessionWorktree.namedFile")(function* (
  reading: Reading,
) {
  const path = yield* namedPath(reading);
  const file = yield* resolvedFile(reading, path);
  if (Option.isNone(file)) return Option.none<SetupFile>();
  const sha256 = yield* digestRegularFile(
    file.value,
    sessionWorktreePolicy.maximumSetupFileBytes,
  );
  return Option.map(sha256, (value) => ({
    path: relative(reading.root, path),
    sha256: value,
  }));
});

type SetupScriptInput = {
  readonly command: readonly string[];
  /** The script a refusal names; setup when absent. */
  readonly role?: ProjectScriptRole;
  readonly rootPath: string;
};

/** The words to review: the program, then every other word once. */
const wordsOf = (command: readonly string[]) => [
  ...command.slice(0, 1).map((argument) => ({ argument, program: true })),
  ...[...new Set(command.slice(1))].map((argument) => ({
    argument,
    program: false,
  })),
];

/**
 * The script the command would run, read where it would run: each file the
 * command names inside the worktree, by the content it resolves to. A command
 * that names no such file runs text a confirmation cannot cover, so the
 * review refuses it.
 */
export const readSetupScript = Effect.fn("SessionWorktree.readSetupScript")(
  function* (fileSystem: FileSystem.FileSystem, input: SetupScriptInput) {
    const root = yield* fileSystem
      .realPath(input.rootPath)
      .pipe(Effect.mapError(() => refused("The worktree cannot be resolved.")));
    const role = input.role ?? "setup";
    const named = yield* Effect.forEach(wordsOf(input.command), (word) =>
      namedFile({ ...word, fileSystem, role, root }),
    );
    const files = named
      .flatMap(Option.toArray)
      .toSorted((left, right) => (left.path < right.path ? -1 : 1));
    if (files.length === 0)
      return yield* Effect.fail(
        refused(
          `The Project ${role} command names no script file inside the worktree, so a confirmation could not cover what it runs. ${WRAP_IT}`,
        ),
      );
    return {
      command: input.command,
      digest: hash(canonicalJson({ command: input.command, files })),
      files,
    } satisfies SetupScript;
  },
);
