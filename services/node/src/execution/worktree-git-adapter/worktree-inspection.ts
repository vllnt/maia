import { Effect } from "effect";

import {
  type InspectedRepository,
  repositoryInspectorInternals,
  repositoryPathKey,
} from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ExecutionWorktreeLaunch,
  ExecutionWorktreeStoredIdentity,
  ImportedWorktreeIdentity,
} from "../storage/index.js";

import {
  type GitOwner,
  nullValue,
  requireWorktreeGitPointer,
  type WorktreeServices,
} from "./worktree-git-adapter.js";

export const gitOwner = (
  commandId: string,
  workspaceId?: string,
): GitOwner => ({
  commandId,
  kind: "git-inspection",
  ...(workspaceId === undefined ? {} : { workspaceId }),
});

const runGit = (
  services: WorktreeServices,
  input: {
    readonly args: readonly string[];
    readonly owner: GitOwner;
    readonly rootPath: string;
  },
) =>
  repositoryInspectorInternals.runManagedGitProcessResult(services.manager, {
    ...input,
    ...repositoryInspectorInternals.managedGitTarget(),
  });

type GitResult = Effect.Success<ReturnType<typeof runGit>>;

const cleanExitCode = (result: GitResult): number | undefined =>
  result.exit.state === "exited" && result.exit.signal === nullValue
    ? (result.exit.code ?? undefined)
    : undefined;

export const successfulGit = (result: GitResult): boolean =>
  cleanExitCode(result) === 0;

export const runGitResult = (
  services: WorktreeServices,
  input: Parameters<typeof runGit>[1],
) => Effect.result(runGit(services, input));

/**
 * Git fails a `git worktree` command that lists the registered worktrees
 * while another adds one ("failed to read .git/worktrees/<name>/commondir"),
 * so parallel creates in one repository leave a branch without its
 * worktree. These commands run one at a time. Each holds the slot for one
 * Git command under its 5-second deadline, and the Node API admits at most
 * 10 requests at once (6 ordinary, 4 Session) besides the one pruning sweep,
 * so a waiter waits for at most about 11 such commands. A request handler is
 * never interrupted by its client, so the wait ends in the Git command.
 */
export const runWorktreeGit = (
  services: WorktreeServices,
  input: Parameters<typeof runGit>[1],
) => services.worktreeCommands.withPermits(1)(runGit(services, input));

export const branchExists = Effect.fn("ExecutionWorktree.branchExists")(
  function* (
    services: WorktreeServices,
    launch: ExecutionWorktreeLaunch,
    owner: GitOwner,
  ) {
    const result = yield* runGit(services, {
      args: ["show-ref", "--verify", "--quiet", `refs/heads/${launch.branch}`],
      owner,
      rootPath: launch.repositoryIdentity.rootPath,
    });
    const code = cleanExitCode(result);
    if (code === 0) return true;
    if (code === 1) return false;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "repository_invalid",
        "Git could not determine whether the worktree branch exists.",
      ),
    );
  },
);

export const worktreeListed = Effect.fn("ExecutionWorktree.worktreeListed")(
  function* (
    services: WorktreeServices,
    launch: ExecutionWorktreeLaunch,
    owner: GitOwner,
  ) {
    const result = yield* runWorktreeGit(services, {
      args: ["worktree", "list", "--porcelain", "-z"],
      owner,
      rootPath: launch.repositoryIdentity.rootPath,
    });
    if (!successfulGit(result)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "Git could not list the registered repository worktrees.",
        ),
      );
    }
    return result.stdout
      .split("\0")
      .filter((field) => field.startsWith("worktree "))
      .map((field) => field.slice("worktree ".length))
      .some(
        (path) =>
          repositoryPathKey(path) === repositoryPathKey(launch.plannedPath),
      );
  },
);

const importedIdentity = (
  inspected: InspectedRepository,
): Effect.Effect<ImportedWorktreeIdentity, NodeRuntimeError> =>
  inspected.gitDirectory === undefined ||
  inspected.gitDirectoryIdentity === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "repository_invalid",
          "Git did not return an exact worktree directory identity.",
        ),
      )
    : Effect.succeed({
        branch: inspected.branch,
        dirty: inspected.dirty,
        gitCommonDirectory: inspected.gitCommonDirectory,
        gitCommonDirectoryIdentity: inspected.gitCommonDirectoryIdentity,
        gitDirectory: inspected.gitDirectory,
        gitDirectoryIdentity: inspected.gitDirectoryIdentity,
        headRevision: inspected.headRevision,
        rootIdentity: inspected.rootIdentity,
        rootPath: inspected.rootPath,
      });

export const inspectWorktree = (
  services: WorktreeServices,
  rootPath: string,
  owner: GitOwner,
) =>
  services.inspector
    .inspect({ owner, rootPath })
    .pipe(Effect.flatMap(importedIdentity));

/**
 * Inspects a known worktree: its `.git` file must still name the stored Git
 * directory, and Git then runs pinned to that directory, so a rewrite after
 * the check changes nothing.
 */
export const inspectKnownWorktree = (
  services: WorktreeServices,
  known: { readonly gitDirectory: string; readonly rootPath: string },
  owner: GitOwner,
) =>
  requireWorktreeGitPointer(known.rootPath, known.gitDirectory).pipe(
    Effect.andThen(
      services.inspector.inspect({
        gitDirectory: known.gitDirectory,
        owner,
        rootPath: known.rootPath,
      }),
    ),
    Effect.flatMap(importedIdentity),
  );

export const exactLaunchIdentity = (
  launch: ExecutionWorktreeLaunch,
  identity: ImportedWorktreeIdentity,
): boolean =>
  repositoryPathKey(identity.rootPath) ===
    repositoryPathKey(launch.plannedPath) &&
  identity.branch === launch.branch &&
  identity.gitCommonDirectory === launch.expectedGitCommonDirectory &&
  identity.gitCommonDirectoryIdentity.device ===
    launch.expectedGitCommonDirectoryIdentity.device &&
  identity.gitCommonDirectoryIdentity.inode ===
    launch.expectedGitCommonDirectoryIdentity.inode;

export const exactStoredIdentity = (
  stored: ExecutionWorktreeStoredIdentity,
  identity: ImportedWorktreeIdentity,
): boolean =>
  repositoryPathKey(stored.rootPath) === repositoryPathKey(identity.rootPath) &&
  stored.rootIdentity.device === identity.rootIdentity.device &&
  stored.rootIdentity.inode === identity.rootIdentity.inode &&
  stored.gitDirectory === identity.gitDirectory &&
  stored.gitDirectoryIdentity.device === identity.gitDirectoryIdentity.device &&
  stored.gitDirectoryIdentity.inode === identity.gitDirectoryIdentity.inode &&
  stored.gitCommonDirectory === identity.gitCommonDirectory &&
  stored.gitCommonDirectoryIdentity.device ===
    identity.gitCommonDirectoryIdentity.device &&
  stored.gitCommonDirectoryIdentity.inode ===
    identity.gitCommonDirectoryIdentity.inode &&
  stored.branch === identity.branch;
