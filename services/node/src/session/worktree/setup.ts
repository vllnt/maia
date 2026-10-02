import { delimiter, isAbsolute, join, relative, resolve } from "node:path";

import { Effect, type FileSystem, Option, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ManagedProcess,
  ManagedProcessExit,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/index.js";

import { isExecutableFile } from "./files.js";
import { sessionWorktreePolicy } from "./policy.js";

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
  readonly temporaryDirectory: string;
  readonly worktree: SetupWorktree;
};

/**
 * Runs a Project's setup command in a new worktree as a managed execution
 * command. A Node passes a runner where its process manager admits Project
 * commands; everywhere else setup fails closed.
 */
export type SessionWorktreeSetupRunner = (
  input: SessionWorktreeSetupInput,
) => Effect.Effect<void, NodeRuntimeError>;

const setupFailed = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const INHERITED_KEYS = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;

const setupEnvironment = (
  base: Readonly<NodeJS.ProcessEnv>,
  temporaryDirectory: string,
): NodeJS.ProcessEnv =>
  Object.fromEntries([
    ...INHERITED_KEYS.flatMap((key) => {
      const value = base[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
    ["TMPDIR", temporaryDirectory],
  ]);

const within = (root: string, path: string): boolean => {
  const relation = relative(root, path);
  return (
    relation === "" || (!relation.startsWith("..") && !isAbsolute(relation))
  );
};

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
      Effect.map(Option.filter((real) => within(input.worktreeRoot, real))),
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
) {
  const process_ = yield* manager.spawn(request);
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

const setupLimits = {
  maximumCpuTimeMilliseconds: sessionWorktreePolicy.setupCpuTimeMilliseconds,
  maximumMemoryBytes: sessionWorktreePolicy.setupMemoryBytes,
  maximumProcessCount: sessionWorktreePolicy.setupProcessCount,
  maximumWallTimeMilliseconds: sessionWorktreePolicy.setupWallTimeMilliseconds,
} as const;

const setupStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: 256 * 1024,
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
  executable: string,
  environment: NodeJS.ProcessEnv,
): ProcessResourceLaunchRequest => ({
  arguments_: input.command.slice(1),
  environment,
  executable,
  limits: setupLimits,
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

const reportFailure = (
  setup: SessionWorktreeSetupInput,
  exit: ManagedProcessExit,
) =>
  Effect.logWarning(
    "maia.node.session_worktree_setup_failed",
    new Map<string, unknown>([
      ["exit", exit.state === "exited" ? String(exit.code) : exit.state],
      ["workspaceId", setup.worktree.workspaceId],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        setupFailed(
          exit.state === "exited"
            ? `The Project setup command exited with code ${String(exit.code)}.`
            : "The Project setup command did not finish.",
        ),
      ),
    ),
  );

export type SessionWorktreeSetupRunnerInput = {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
};

const runSetup = Effect.fn("SessionWorktree.setup")(function* (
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
      setupFailed("The Project setup command was not found."),
    );
  const environment = setupEnvironment(
    input.environment,
    setup.temporaryDirectory,
  );
  const managed = yield* Effect.scoped(
    runManaged(
      input.manager,
      launchRequest(setup, executable.value, environment),
    ),
  );
  if (!succeeded(managed.exit)) yield* reportFailure(setup, managed.exit);
});

/**
 * The Project setup runner over the Node's process manager; of the Node's
 * environment, the locale, home, user and PATH pass on and nothing else.
 */
export const makeSessionWorktreeSetupRunner =
  (input: SessionWorktreeSetupRunnerInput): SessionWorktreeSetupRunner =>
  (setup) =>
    runSetup(input, setup);
