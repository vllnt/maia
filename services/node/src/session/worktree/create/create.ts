import type { SessionCreateParameters } from "@maiaos/protocol";
import type { ExecutionWorktreeOperation } from "@maiaos/protocol/execution-candidate";
import { Effect, FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  CreateSessionWorktree,
  SessionWorktreeSource,
} from "../../storage/index.js";
import {
  readSessionWorktreeConfig,
  type SessionWorktreeConfig,
} from "../config/index.js";
import {
  derivedCommandId,
  gitFor,
  requireLiveWorktree,
  requireRecord,
  type SessionWorktreeServiceInput,
} from "../context/index.js";
import { readCopySources, writeCopies } from "../copies/index.js";
import {
  existsAtRevision,
  resolveBaseRevision,
  type SessionGit,
} from "../git/index.js";

export type CodingSessionParameters = SessionCreateParameters & {
  readonly worktree: { readonly baseRef: string; readonly branch?: string };
};

/** The requested Workspace's registered repository, re-verified on disk. */
const readVerifiedSource = Effect.fn("SessionWorktree.readVerifiedSource")(
  function* (
    input: SessionWorktreeServiceInput,
    workspaceId: string,
    purpose: "provision" | "read",
  ) {
    const source = yield* input.database.sessionWorktrees.readSource(
      workspaceId,
      purpose,
    );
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

const requireCreated = (
  operation: ExecutionWorktreeOperation,
  workspaceId: string,
): Effect.Effect<string, NodeRuntimeError> =>
  operation.state === "succeeded"
    ? Effect.succeed(workspaceId)
    : Effect.fail(
        worktreeNotCreated(
          operation.state === "failed" ? operation.failure : undefined,
        ),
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
  request: { readonly actorId?: string; readonly commandId: string },
): Effect.Effect<ExecutionWorktreeOperation, NodeRuntimeError> =>
  operation.state === "outcome_unknown"
    ? input.worktrees
        .reconcile(
          {
            commandId: derivedCommandId(
              "command_worktree_reconcile",
              request.commandId,
              operation.revision,
            ),
            expectedOperationRevision: operation.revision,
            operationId: operation.id,
          },
          request.actorId,
        )
        .pipe(Effect.map((reconciled) => reconciled.operation))
    : Effect.succeed(operation);

/** A new worktree Workspace through the existing worktree owner. */
const createWorktreeWorkspace = Effect.fn("SessionWorktree.createWorkspace")(
  function* (
    input: SessionWorktreeServiceInput,
    source: SessionWorktreeSource,
    request: {
      readonly actorId?: string;
      readonly baseRevision: string;
      readonly branch?: string;
      readonly commandId: string;
    },
  ) {
    const created = yield* input.worktrees.create(
      {
        baseRevision: request.baseRevision,
        ...(request.branch === undefined ? {} : { branch: request.branch }),
        commandId: derivedCommandId("command_worktree", request.commandId),
        expectedProjectRevision: source.projectRevision,
        kind: "git-worktree",
        projectId: source.projectId,
        repositoryId: source.repositoryId,
      },
      request.actorId,
    );
    const operation = yield* reconcileUnknown(
      input,
      created.operation,
      request,
    );
    return yield* requireCreated(operation, created.workspace.id);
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

const createdWorktree = (
  parameters: CodingSessionParameters,
  created: {
    readonly baseRevision: string;
    readonly branch: string;
    readonly config: SessionWorktreeConfig;
    readonly workspaceId: string;
  },
) =>
  ({
    baseRef: parameters.worktree.baseRef,
    baseRevision: created.baseRevision,
    branch: created.branch,
    copiedPaths: created.config.copy,
    ...(created.config.setup === undefined
      ? {}
      : { setupCommand: created.config.setup }),
    sourceWorkspaceId: parameters.workspaceId,
    workerSkills: created.config.workerSkills,
    workspaceId: created.workspaceId,
  }) satisfies CreateSessionWorktree;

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
    actorId?: string,
  ) {
    const { commandId, workspaceId } = parameters;
    const { baseRef, branch } = parameters.worktree;
    const source = yield* readVerifiedSource(input, workspaceId, "provision");
    const git = gitFor(input, { commandId });
    const config = yield* readSessionWorktreeConfig(source.rootPath);
    const sources = yield* readCopySources(git, source.rootPath, config.copy);
    const baseRevision = yield* resolveCheckedBase(git, source.rootPath, {
      baseRef,
      copy: config.copy,
    });
    const codingWorkspaceId = yield* createWorktreeWorkspace(input, source, {
      actorId,
      baseRevision,
      ...(branch === undefined ? {} : { branch }),
      commandId,
    });
    const worktree = yield* requireLiveWorktree(input, codingWorkspaceId);
    yield* copyInto(input, worktree.rootPath, sources);
    return createdWorktree(parameters, {
      baseRevision,
      branch: worktree.branch,
      config,
      workspaceId: codingWorkspaceId,
    });
  },
);

/**
 * The commit a fork of a coding Session starts from: its branch tip, read in
 * the registered repository so the Session's own worktree is never entered.
 * Uncommitted work is not part of it.
 */
export const sessionCheckpoint = Effect.fn("SessionWorktree.checkpoint")(
  function* (input: SessionWorktreeServiceInput, sessionId: string) {
    const record = yield* requireRecord(input, sessionId);
    const source = yield* readVerifiedSource(
      input,
      record.sourceWorkspaceId,
      "read",
    );
    return yield* resolveBaseRevision(
      gitFor(input, { workspaceId: record.sourceWorkspaceId }),
      source.rootPath,
      `refs/heads/${record.branch}`,
    );
  },
);
