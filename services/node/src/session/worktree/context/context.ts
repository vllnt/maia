import { createHash } from "node:crypto";

import type { FileSystem } from "effect";
import { Effect } from "effect";

import {
  type ExecutionWorktreeGitAdapter,
  requireWorktreeGitPointer,
} from "../../../execution/index.js";
import type { RepositoryInspector } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseOperations } from "../../../storage/database/operations/index.js";
import type { SessionWorktreeRecord } from "../../storage/index.js";
import type { SessionGit } from "../git/index.js";
import type {
  ContainedServer,
  SessionWorktreeSetupRunner,
} from "../setup/index.js";

export type SessionWorktreeServiceInput = {
  readonly database: Pick<
    NodeDatabaseOperations,
    "readExecutionWorktreeIdentity" | "sessionWorktrees" | "showWorkspace"
  >;
  readonly fileSystem: FileSystem.FileSystem;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
  /** Where the Node keeps its private files (diff indexes, setup temp). */
  readonly nodePrivateRoot: string;
  readonly pruneDelayMilliseconds?: number;
  readonly pruneIntervalMilliseconds?: number;
  /** Runs a Project's dev command until its scope closes; a Node without it runs no dev server. */
  readonly serve?: ContainedServer;
  /** The Node's contained script runner; it refuses each setup where this host cannot run it. */
  readonly setup: SessionWorktreeSetupRunner;
  readonly worktrees: ExecutionWorktreeGitAdapter["Service"];
};

/** A deterministic command identifier derived from others, for retries. */
export const derivedCommandId = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40)}`;

export const gitFor = (
  input: SessionWorktreeServiceInput,
  owner: { readonly commandId?: string; readonly workspaceId?: string },
  gitDirectory?: string,
): SessionGit => ({
  ...(gitDirectory === undefined ? {} : { gitDirectory }),
  manager: input.manager,
  owner: { ...owner, kind: "git-inspection" },
});

const worktreeGone = () =>
  makeNodeRuntimeError(
    "repository_invalid",
    "The coding Session worktree moved, changed identity or is gone.",
  );

export const requireRecord = (
  input: SessionWorktreeServiceInput,
  sessionId: string,
): Effect.Effect<SessionWorktreeRecord, NodeRuntimeError> =>
  input.database.sessionWorktrees
    .read(sessionId)
    .pipe(
      Effect.flatMap((record) =>
        record === undefined
          ? Effect.fail(
              makeNodeRuntimeError(
                "configuration_invalid",
                "The Session has no worktree of its own; a coding Session has one.",
              ),
            )
          : Effect.succeed(record),
      ),
    );

const requireWorktree = (owned: boolean) =>
  Effect.fn("SessionWorktree.requireWorktree")(function* (
    input: SessionWorktreeServiceInput,
    workspaceId: string,
  ) {
    const identity =
      yield* input.database.readExecutionWorktreeIdentity(workspaceId);
    if (
      identity.lifecycleState !== "ready" ||
      (owned && identity.ownershipKind !== "maia-created")
    )
      return yield* Effect.fail(worktreeGone());
    yield* input.inspector.revalidate(identity);
    yield* requireWorktreeGitPointer(identity.rootPath, identity.gitDirectory);
    return identity;
  });

/**
 * The live worktree, checked without running Git there: its folder and
 * both Git directories keep their identities, and its `.git` file still
 * names its own Git directory. The Node never uses a moved, missing or
 * re-pointed worktree, or one it did not create.
 */
export const requireLiveWorktree = requireWorktree(true);

/** The same checks for a worktree the Node reads, whoever created it. */
export const requireReadyWorktree = requireWorktree(false);

/**
 * Where a Workspace's checkout lives and the Git that reads it: a worktree
 * through its own Git directory, the Project's checkout at its registered
 * root, each checked first as a launch checks it.
 */
export const checkoutOf = Effect.fn("SessionWorktree.checkoutOf")(function* (
  input: SessionWorktreeServiceInput,
  workspaceId: string,
) {
  const { workspace } = yield* input.database.showWorkspace(workspaceId);
  if (workspace.kind === "git-worktree") {
    const worktree = yield* requireReadyWorktree(input, workspaceId);
    return {
      git: gitFor(input, { workspaceId }, worktree.gitDirectory),
      rootPath: worktree.rootPath,
    };
  }
  const source = yield* input.database.sessionWorktrees.readSource(workspaceId);
  yield* input.inspector.revalidate({
    gitCommonDirectory: source.gitCommonDirectory,
    gitCommonDirectoryIdentity: {
      device: source.gitCommonDevice,
      inode: source.gitCommonInode,
    },
    rootIdentity: { device: source.rootDevice, inode: source.rootInode },
    rootPath: source.rootPath,
  });
  return { git: gitFor(input, { workspaceId }), rootPath: source.rootPath };
});
