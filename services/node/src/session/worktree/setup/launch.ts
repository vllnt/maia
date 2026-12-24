import { Effect, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ManagedProcessExit,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";
import { sessionWorktreePolicy } from "../config/index.js";

import type {
  ProjectScriptRole,
  SessionWorktreeSetupInput,
  SetupLaunch,
  SetupWorktree,
} from "./contract.js";

export const setupFailed = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const INHERITED_KEYS = ["LANG", "LC_ALL", "PATH", "USER"] as const;

/** The scratch folder is also HOME, so a tool's caches land there and not in the Node's own home. */
export const setupEnvironment = (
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

/** The Node drains the output and keeps none: a setup may print what it reads. */
export const drainOutput = (process_: ManagedProcess) =>
  Stream.runDrain(
    process_.standardOutput.pipe(Stream.merge(process_.standardError)),
  );

export const runManaged = Effect.fn("SessionWorktree.runSetup")(function* (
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
export const wallTimeOf = (input: SessionWorktreeSetupInput): number =>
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

export const launchRequest = (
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

export const succeeded = (exit: ManagedProcessExit): boolean =>
  exit.state === "exited" && exit.code === 0 && typeof exit.signal !== "string";

export const roleOf = (setup: SessionWorktreeSetupInput): ProjectScriptRole =>
  setup.role ?? "setup";

export const reportFailure = (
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
