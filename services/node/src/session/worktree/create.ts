import type { SessionCreateParameters } from "@maiaos/protocol";
import type { ExecutionWorktreeOperation } from "@maiaos/protocol/execution-candidate";
import { Effect, FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  CreateSessionWorktree,
  SessionWorktreeSource,
} from "../storage/index.js";

import { readSessionWorktreeConfig } from "./config.js";
import {
  derivedCommandId,
  gitFor,
  requireLiveWorktree,
  type SessionWorktreeServiceInput,
} from "./context.js";
import { readCopySources, writeCopies } from "./copies.js";
import {
  existsAtRevision,
  resolveBaseRevision,
  type SessionGit,
} from "./git.js";

export type CodingSessionParameters = SessionCreateParameters & {
  readonly worktree: { readonly baseRef: string };
};

/** The requested Workspace's registered repository, re-verified on disk. */
const readVerifiedSource = Effect.fn("SessionWorktree.readVerifiedSource")(
  function* (input: SessionWorktreeServiceInput, workspaceId: string) {
    const source =
      yield* input.database.sessionWorktrees.readSource(workspaceId);
    yield* input.inspector.revalidate({
      gitCommonDirectory: source.gitCommonDirectory,
      gitCommonDirectoryIdentity: {
        device: source.gitCommonDevice,
        inode: source.gitCommonInode,
      },
      rootIdentity: { device: source.rootDevice, inode: source.rootInode },
      rootPath: source.rootPath,
    });
    return source;
  },
);

const worktreeNotCreated = (failure: string | undefined): NodeRuntimeError =>
  failure === undefined
    ? makeNodeRuntimeError(
        "outcome_unknown",
        "The coding Session worktree outcome is unknown; retry with the same command ID.",
        true,
      )
    : makeNodeRuntimeError(
        "storage_conflict",
        `The coding Session worktree was not created: ${failure}.`,
      );

/**
 * The worktree owner reconciles an unknown worktree outcome (of an earlier
 * attempt of this command, or of this one) at once: an exact worktree at the
 * base commit completes it, an absent one fails it. The command ID fixes the
 * operation, so the person never reconciles it by hand.
 */
const reconcileUnknown = (
  input: SessionWorktreeServiceInput,
  operation: ExecutionWorktreeOperation,
  commandId: string,
): Effect.Effect<ExecutionWorktreeOperation, NodeRuntimeError> =>
  operation.state === "outcome_unknown"
    ? input.worktrees
        .reconcile({
          commandId: derivedCommandId(
            "command_worktree_reconcile",
            commandId,
            operation.revision,
          ),
          expectedOperationRevision: operation.revision,
          operationId: operation.id,
        })
        .pipe(Effect.map((reconciled) => reconciled.operation))
    : Effect.succeed(operation);

/** A new worktree Workspace through the existing worktree owner. */
const createWorktreeWorkspace = Effect.fn("SessionWorktree.createWorkspace")(
  function* (
    input: SessionWorktreeServiceInput,
    source: SessionWorktreeSource,
    request: { readonly baseRevision: string; readonly commandId: string },
  ) {
    const created = yield* input.worktrees.create({
      baseRevision: request.baseRevision,
      commandId: derivedCommandId("command_worktree", request.commandId),
      expectedProjectRevision: source.projectRevision,
      kind: "git-worktree",
      projectId: source.projectId,
      repositoryId: source.repositoryId,
    });
    const { workspace } = created;
    const operation = yield* reconcileUnknown(
      input,
      created.operation,
      request.commandId,
    );
    if (operation.state === "succeeded") return workspace.id;
    return yield* Effect.fail(
      worktreeNotCreated(
        operation.state === "failed" ? operation.failure : undefined,
      ),
    );
  },
);

/** A copy may not land on a file the base commit holds; checked first. */
const requireCopiesAbsentAtBase = (
  git: SessionGit,
  rootPath: string,
  input: { readonly baseRevision: string; readonly paths: readonly string[] },
) =>
  Effect.forEach(
    input.paths,
    (path) =>
      existsAtRevision(git, {
        path,
        revision: input.baseRevision,
        rootPath,
      }).pipe(
        Effect.filterOrFail(
          (exists) => !exists,
          () =>
            makeNodeRuntimeError(
              "configuration_invalid",
              `The base commit already holds ${path}, which the Project copies in.`,
            ),
        ),
      ),
    { discard: true },
  );

/** The base commit, which must not already hold a file the Project copies. */
const resolveCheckedBase = (
  git: SessionGit,
  rootPath: string,
  input: { readonly baseRef: string; readonly copy: readonly string[] },
) =>
  resolveBaseRevision(git, rootPath, input.baseRef).pipe(
    Effect.tap((baseRevision) =>
      requireCopiesAbsentAtBase(git, rootPath, {
        baseRevision,
        paths: input.copy,
      }),
    ),
  );

const copyInto = (
  input: SessionWorktreeServiceInput,
  rootPath: string,
  sources: Parameters<typeof writeCopies>[1],
) =>
  writeCopies(rootPath, sources).pipe(
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
  );

/**
 * Creates the worktree Workspace a coding Session runs in: the base ref
 * resolves in the registered repository, every listed git-ignored file is
 * read before the worktree exists, and the copies land without following a
 * link.
 */
export const createSessionWorktree = Effect.fn("SessionWorktree.create")(
  function* (
    input: SessionWorktreeServiceInput,
    parameters: CodingSessionParameters,
  ) {
    const source = yield* readVerifiedSource(input, parameters.workspaceId);
    const git = gitFor(input, { commandId: parameters.commandId });
    const config = yield* readSessionWorktreeConfig(source.rootPath);
    const sources = yield* readCopySources(git, source.rootPath, config.copy);
    const { baseRef } = parameters.worktree;
    const baseRevision = yield* resolveCheckedBase(git, source.rootPath, {
      baseRef,
      copy: config.copy,
    });
    const workspaceId = yield* createWorktreeWorkspace(input, source, {
      baseRevision,
      commandId: parameters.commandId,
    });
    const worktree = yield* requireLiveWorktree(input, workspaceId);
    yield* copyInto(input, worktree.rootPath, sources);
    return {
      baseRef,
      baseRevision,
      branch: worktree.branch,
      copiedPaths: config.copy,
      ...(config.setup === undefined ? {} : { setupCommand: config.setup }),
      sourceWorkspaceId: parameters.workspaceId,
      workerSkills: config.workerSkills,
      workspaceId,
    } satisfies CreateSessionWorktree;
  },
);
