import { createHash } from "node:crypto";

import type { FileSystem } from "effect";
import { Effect } from "effect";

import type { ExecutionWorktreeGitAdapter } from "../../execution/index.js";
import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type { SessionWorktreeRecord } from "../storage/index.js";

import type { SessionGit } from "./git.js";
import type { SessionWorktreeSetupRunner } from "./setup.js";

export type SessionWorktreeServiceInput = {
  readonly database: Pick<
    NodeDatabaseResource,
    "readExecutionWorktreeIdentity" | "sessionWorktrees"
  >;
  readonly fileSystem: FileSystem.FileSystem;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
  /** Where the Node keeps its private files (diff indexes, setup temp). */
  readonly nodePrivateRoot: string;
  readonly pruneDelayMilliseconds?: number;
  readonly pruneIntervalMilliseconds?: number;
  /** Present where the process manager admits Project commands. */
  readonly setup?: SessionWorktreeSetupRunner;
  readonly worktrees: ExecutionWorktreeGitAdapter["Service"];
};

/** A deterministic command identifier derived from others, for retries. */
export const derivedCommandId = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40)}`;

export const gitFor = (
  input: SessionWorktreeServiceInput,
  owner: { readonly commandId?: string; readonly workspaceId?: string },
): SessionGit => ({
  manager: input.manager,
  owner: { ...owner, kind: "git-inspection" },
});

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

/**
 * The live worktree after the Node re-observed it: the Node never uses a
 * moved, missing or re-pointed worktree, or one it did not create.
 */
export const requireLiveWorktree = Effect.fn("SessionWorktree.requireLive")(
  function* (input: SessionWorktreeServiceInput, workspaceId: string) {
    yield* input.worktrees.status(workspaceId);
    const identity =
      yield* input.database.readExecutionWorktreeIdentity(workspaceId);
    if (
      identity.lifecycleState === "ready" &&
      identity.ownershipKind === "maia-created"
    )
      return identity;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "repository_invalid",
        "The coding Session worktree moved, changed identity or is gone.",
      ),
    );
  },
);
