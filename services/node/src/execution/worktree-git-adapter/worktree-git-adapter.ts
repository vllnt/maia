import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { Effect, type Semaphore } from "effect";

import {
  type RepositoryInspector,
  repositoryPathKey,
} from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ProcessResourceManagerService,
  ProcessResourceOwner,
} from "../../runtime/process/resource/contract/index.js";
import type {
  ExecutionDatabaseOperations,
  ExecutionWorktreeLaunch,
} from "../storage/index.js";

const MANAGED_WORKTREE_ROOT_NAME = ".maia-worktrees";
export const nullValue: null = JSON.parse("null");

export type WorktreeDatabase = Pick<
  ExecutionDatabaseOperations,
  | "claimPreparedExecutionWorktreeCheckpoint"
  | "claimPreparedExecutionWorktreeOperation"
  | "planExecutionWorktreeRemove"
  | "prepareExecutionWorktreeCheckpoint"
  | "prepareExecutionWorktreeCreate"
  | "prepareExecutionWorktreeImport"
  | "prepareExecutionWorktreeRemove"
  | "readExecutionWorktreeIdentity"
  | "readExecutionWorktreeLaunch"
  | "reconcileExecutionWorktreeOperation"
  | "recordExecutionWorktreeObservation"
  | "settleExecutionWorktreeCheckpoint"
  | "settleExecutionWorktreeOperation"
  | "showExecutionWorktreeCheckpoint"
  | "showExecutionWorktreeStatus"
>;

export type WorktreeAdapterInput = {
  readonly database: WorktreeDatabase;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
};

export type WorktreeServices = WorktreeAdapterInput & {
  /** One `git worktree` command at a time; see `runWorktreeGit`. */
  readonly worktreeCommands: Semaphore.Semaphore;
};

export type GitOwner = ProcessResourceOwner & {
  readonly kind: "git-inspection";
};

const isMissingError = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error as NodeJS.ErrnoException).code === "ENOENT";

export const observePath = Effect.fn("ExecutionWorktree.observePath")(
  function* (path: string) {
    const result = yield* Effect.result(
      Effect.tryPromise({
        catch: (error) => error,
        try: () => lstat(path, { bigint: true }),
      }),
    );
    if (result._tag === "Success") {
      return { metadata: result.success, state: "present" } as const;
    }
    if (isMissingError(result.failure)) return { state: "missing" } as const;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "repository_invalid",
        "The worktree path could not be inspected safely.",
      ),
    );
  },
);

const ownedSafeDirectory = (metadata: BigIntStats): boolean =>
  metadata.isDirectory() &&
  !metadata.isSymbolicLink() &&
  (typeof process.getuid !== "function" ||
    metadata.uid === BigInt(process.getuid())) &&
  (metadata.mode & 0o022n) === 0n;

const managedRootPath = (
  launch: ExecutionWorktreeLaunch,
): Effect.Effect<string, NodeRuntimeError> => {
  const managedRoot = dirname(launch.plannedPath);
  return basename(managedRoot) === MANAGED_WORKTREE_ROOT_NAME &&
    repositoryPathKey(dirname(managedRoot)) ===
      repositoryPathKey(dirname(launch.repositoryIdentity.rootPath))
    ? Effect.succeed(managedRoot)
    : Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The prepared worktree path is outside its Maia-managed root.",
        ),
      );
};

const isAlreadyPresent = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error as NodeJS.ErrnoException).code === "EEXIST";

const createManagedRoot = Effect.fn("ExecutionWorktree.createManagedRoot")(
  function* (managedRoot: string) {
    const created = yield* Effect.result(
      Effect.tryPromise({
        catch: (error) => error,
        try: () => mkdir(managedRoot, { mode: 0o700 }),
      }),
    );
    if (created._tag === "Failure" && !isAlreadyPresent(created.failure)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The Maia-managed worktree root could not be created.",
        ),
      );
    }
  },
);

export const requireManagedRoot = Effect.fn(
  "ExecutionWorktree.requireManagedRoot",
)(function* (launch: ExecutionWorktreeLaunch) {
  const managedRoot = yield* managedRootPath(launch);
  yield* createManagedRoot(managedRoot);
  const root = yield* observePath(managedRoot);
  if (root.state === "present" && ownedSafeDirectory(root.metadata)) return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "path_invalid",
      "The Maia-managed worktree root is unsafe.",
    ),
  );
});

const pointerChanged = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "repository_invalid",
    "The worktree's .git file no longer names its Git directory.",
  );

const readPointer = (path: string) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: pointerChanged,
      try: () => open(path, constants.O_RDONLY | constants.O_NOFOLLOW),
    }),
    (handle) =>
      Effect.tryPromise({
        catch: pointerChanged,
        try: () =>
          handle
            .stat()
            .then((metadata) =>
              metadata.isFile() && metadata.size <= 4096
                ? handle.readFile({ encoding: "utf8" })
                : "",
            ),
      }),
    (handle) =>
      Effect.tryPromise({
        catch: pointerChanged,
        try: () => handle.close(),
      }).pipe(Effect.ignore),
  );

/**
 * A linked worktree's `.git` is a file naming its Git directory. Its worker
 * may rewrite it to point Git at a directory with its own configuration
 * (filters, hooks), so the Node checks it, without following a link, before
 * any Git command runs there.
 */
export const requireWorktreeGitPointer = Effect.fn(
  "ExecutionWorktree.requireGitPointer",
)(function* (rootPath: string, gitDirectory: string) {
  const text = yield* readPointer(resolve(rootPath, ".git"));
  const match = /^gitdir: (.+)\n?$/u.exec(text);
  if (
    match?.[1] !== undefined &&
    repositoryPathKey(resolve(rootPath, match[1])) ===
      repositoryPathKey(gitDirectory)
  )
    return;
  return yield* Effect.fail(pointerChanged());
});
