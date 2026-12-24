import type { Effect, FileSystem, Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ManagedProcessExit,
  ProcessResourceManagerService,
} from "../../../runtime/process/resource/contract/index.js";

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
