import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type {
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeFailure,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeOperation,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";
import { Context, Effect, Exit, Layer, Option, Semaphore } from "effect";

import {
  type InspectedRepository,
  type RepositoryInspector,
  repositoryInspectorInternals,
  repositoryPathKey,
} from "../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type {
  ProcessResourceManagerService,
  ProcessResourceOwner,
} from "../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import {
  executionWorktreeCheckpointRequestDigest,
  executionWorktreeCreateRequestDigest,
  executionWorktreeImportRequestDigest,
  executionWorktreeReconcileRequestDigest,
  executionWorktreeRemoveRequestDigest,
} from "./request-digest.js";
import type {
  ExecutionWorktreeCheckpointSettlement,
  ExecutionWorktreeLaunch,
  ExecutionWorktreeSettlement,
  ExecutionWorktreeStoredIdentity,
  ImportedWorktreeIdentity,
} from "./storage/index.js";

const MANAGED_WORKTREE_ROOT_NAME = ".maia-worktrees";
const nullValue: null = JSON.parse("null");

type WorktreeDatabase = Pick<
  NodeDatabaseResource,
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

type WorktreeAdapterInput = {
  readonly database: WorktreeDatabase;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
};

type WorktreeServices = WorktreeAdapterInput & {
  /** One `git worktree` command at a time; see `runWorktreeGit`. */
  readonly worktreeCommands: Semaphore.Semaphore;
};

type GitOwner = ProcessResourceOwner & {
  readonly kind: "git-inspection";
};

const isMissingError = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error as NodeJS.ErrnoException).code === "ENOENT";

const observePath = Effect.fn("ExecutionWorktree.observePath")(function* (
  path: string,
) {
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
});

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

const requireManagedRoot = Effect.fn("ExecutionWorktree.requireManagedRoot")(
  function* (launch: ExecutionWorktreeLaunch) {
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
  },
);

const gitOwner = (commandId: string, workspaceId?: string): GitOwner => ({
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

const successfulGit = (result: GitResult): boolean =>
  cleanExitCode(result) === 0;

const runGitResult = (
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
const runWorktreeGit = (
  services: WorktreeServices,
  input: Parameters<typeof runGit>[1],
) => services.worktreeCommands.withPermits(1)(runGit(services, input));

const branchExists = Effect.fn("ExecutionWorktree.branchExists")(function* (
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
});

const worktreeListed = Effect.fn("ExecutionWorktree.worktreeListed")(function* (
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
});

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

const inspectWorktree = (
  services: WorktreeServices,
  rootPath: string,
  owner: GitOwner,
) =>
  services.inspector
    .inspect({ owner, rootPath })
    .pipe(Effect.flatMap(importedIdentity));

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

/**
 * Inspects a known worktree: its `.git` file must still name the stored Git
 * directory, and Git then runs pinned to that directory, so a rewrite after
 * the check changes nothing.
 */
const inspectKnownWorktree = (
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

const exactLaunchIdentity = (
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

const exactStoredIdentity = (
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

const unknownSettlement = (
  error: NodeRuntimeError,
): Extract<
  ExecutionWorktreeSettlement,
  { readonly state: "cleanup_unknown" | "outcome_unknown" }
> =>
  error.code === "resource_cleanup_failed"
    ? { state: "cleanup_unknown" }
    : { state: "outcome_unknown" };

const failedSettlement = (
  failure: ExecutionWorktreeFailure,
): Extract<ExecutionWorktreeSettlement, { readonly state: "failed" }> => ({
  failure,
  state: "failed",
});

const inspectCreateOutcome = Effect.fn(
  "ExecutionWorktree.inspectCreateOutcome",
)(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
  owner: GitOwner,
): Effect.fn.Return<ExecutionWorktreeSettlement> {
  const path = yield* Effect.result(observePath(launch.plannedPath));
  if (path._tag === "Failure") {
    return { state: "outcome_unknown" };
  }
  if (path.success.state === "missing") {
    const branch = yield* Effect.result(branchExists(services, launch, owner));
    if (branch._tag === "Failure") return unknownSettlement(branch.failure);
    return branch.success
      ? { state: "outcome_unknown" }
      : failedSettlement("git_failed");
  }
  const inspected = yield* Effect.result(
    inspectWorktree(services, launch.plannedPath, owner),
  );
  if (inspected._tag === "Failure") {
    return unknownSettlement(inspected.failure);
  }
  return exactLaunchIdentity(launch, inspected.success) &&
    inspected.success.headRevision === launch.baseRevision
    ? { identity: inspected.success, state: "succeeded" }
    : { state: "outcome_unknown" };
});

const validateCreatePreflight = Effect.fn(
  "ExecutionWorktree.validateCreatePreflight",
)(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
  owner: GitOwner,
): Effect.fn.Return<ExecutionWorktreeSettlement | undefined> {
  const repository = yield* Effect.result(
    services.inspector.revalidate(launch.repositoryIdentity),
  );
  if (repository._tag === "Failure") {
    return failedSettlement("repository_changed");
  }
  const root = yield* Effect.result(requireManagedRoot(launch));
  if (root._tag === "Failure") return failedSettlement("path_conflict");
  const path = yield* Effect.result(observePath(launch.plannedPath));
  if (path._tag === "Failure" || path.success.state !== "missing") {
    return failedSettlement("path_conflict");
  }
  const base = yield* runGitResult(services, {
    args: ["cat-file", "-e", `${launch.baseRevision}^{commit}`],
    owner,
    rootPath: launch.repositoryIdentity.rootPath,
  });
  if (base._tag === "Failure") return unknownSettlement(base.failure);
  if (!successfulGit(base.success))
    return failedSettlement("repository_changed");
  const branch = yield* Effect.result(branchExists(services, launch, owner));
  if (branch._tag === "Failure") return unknownSettlement(branch.failure);
  return branch.success ? failedSettlement("branch_conflict") : undefined;
});

const createWorktree = Effect.fn("ExecutionWorktree.createManaged")(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.fn.Return<ExecutionWorktreeSettlement> {
  const owner = gitOwner(
    launch.operation.commandId,
    launch.operation.workspaceId,
  );
  const preflight = yield* validateCreatePreflight(services, launch, owner);
  if (preflight !== undefined) return preflight;
  const mutation = yield* Effect.result(
    runWorktreeGit(services, {
      args: [
        "worktree",
        "add",
        "--no-track",
        "-b",
        launch.branch,
        launch.plannedPath,
        launch.baseRevision,
      ],
      owner,
      rootPath: launch.repositoryIdentity.rootPath,
    }),
  );
  if (mutation._tag === "Failure") {
    return unknownSettlement(mutation.failure);
  }
  return yield* inspectCreateOutcome(services, launch, owner);
});

const importWorktree = Effect.fn("ExecutionWorktree.importManaged")(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.fn.Return<ExecutionWorktreeSettlement> {
  const owner = gitOwner(
    launch.operation.commandId,
    launch.operation.workspaceId,
  );
  const repository = yield* Effect.result(
    services.inspector.revalidate(launch.repositoryIdentity),
  );
  if (repository._tag === "Failure") {
    return failedSettlement("repository_changed");
  }
  const inspected = yield* Effect.result(
    inspectWorktree(services, launch.plannedPath, owner),
  );
  if (inspected._tag === "Failure") {
    return [
      "repository_unavailable",
      "resource_cleanup_failed",
      "transport_failed",
    ].includes(inspected.failure.code)
      ? unknownSettlement(inspected.failure)
      : failedSettlement("worktree_missing");
  }
  return exactLaunchIdentity(launch, inspected.success)
    ? { identity: inspected.success, state: "succeeded" }
    : failedSettlement("identity_changed");
});

type RemovalObservation = {
  readonly commandSucceeded: boolean;
  readonly identity: ImportedWorktreeIdentity;
  readonly launch: ExecutionWorktreeLaunch;
  readonly owner: GitOwner;
  readonly services: WorktreeServices;
};

const inspectRemovalOutcome = Effect.fn(
  "ExecutionWorktree.inspectRemovalOutcome",
)(function* (
  input: RemovalObservation,
): Effect.fn.Return<ExecutionWorktreeSettlement> {
  const path = yield* Effect.result(observePath(input.launch.plannedPath));
  const listed = yield* Effect.result(
    worktreeListed(input.services, input.launch, input.owner),
  );
  if (listed._tag === "Failure") return unknownSettlement(listed.failure);
  if (
    path._tag === "Success" &&
    path.success.state === "missing" &&
    listed._tag === "Success" &&
    !listed.success
  ) {
    return { identity: input.identity, state: "succeeded" };
  }
  if (!input.commandSucceeded && path._tag === "Success") {
    return failedSettlement(
      path.success.state === "missing" ? "worktree_missing" : "worktree_active",
    );
  }
  return { state: "outcome_unknown" };
});

type RemovalPreflight =
  | { readonly identity: ImportedWorktreeIdentity; readonly kind: "ready" }
  | {
      readonly kind: "settled";
      readonly settlement: ExecutionWorktreeSettlement;
    };

const settledRemovalPreflight = (
  failure: ExecutionWorktreeFailure,
): RemovalPreflight => ({
  kind: "settled",
  settlement: failedSettlement(failure),
});

const removalIdentityFailure = (
  stored: ExecutionWorktreeStoredIdentity,
  inspected: ImportedWorktreeIdentity,
): ExecutionWorktreeFailure | undefined => {
  if (!exactStoredIdentity(stored, inspected)) return "identity_changed";
  if (inspected.dirty) return "worktree_dirty";
  return undefined;
};

const removalInspectionPreflight = (
  error: NodeRuntimeError,
): RemovalPreflight => ({
  kind: "settled",
  settlement: [
    "repository_unavailable",
    "resource_cleanup_failed",
    "transport_failed",
  ].includes(error.code)
    ? unknownSettlement(error)
    : failedSettlement("worktree_moved"),
});

const inspectRemovalPreflight = Effect.fn(
  "ExecutionWorktree.inspectRemovalPreflight",
)(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
  owner: GitOwner,
): Effect.fn.Return<RemovalPreflight> {
  const stored = yield* Effect.result(
    services.database.readExecutionWorktreeIdentity(
      launch.operation.workspaceId,
    ),
  );
  if (stored._tag === "Failure")
    return settledRemovalPreflight("identity_changed");
  const path = yield* Effect.result(observePath(launch.plannedPath));
  if (path._tag === "Failure" || path.success.state === "missing")
    return settledRemovalPreflight("worktree_missing");
  const known = {
    gitDirectory: stored.success.gitDirectory,
    rootPath: launch.plannedPath,
  };
  const inspected = yield* Effect.result(
    inspectKnownWorktree(services, known, owner),
  );
  if (inspected._tag === "Failure")
    return removalInspectionPreflight(inspected.failure);
  const failure = removalIdentityFailure(stored.success, inspected.success);
  return failure === undefined
    ? { identity: inspected.success, kind: "ready" }
    : settledRemovalPreflight(failure);
});

const removeOwnedWorktree = Effect.fn("ExecutionWorktree.removeOwned")(
  function* (
    input: Omit<RemovalObservation, "commandSucceeded">,
  ): Effect.fn.Return<ExecutionWorktreeSettlement> {
    const repository = yield* Effect.result(
      input.services.inspector.revalidate(input.launch.repositoryIdentity),
    );
    if (repository._tag === "Failure") {
      return failedSettlement("repository_changed");
    }
    const mutation = yield* Effect.result(
      runWorktreeGit(input.services, {
        args: ["worktree", "remove", input.launch.plannedPath],
        owner: input.owner,
        rootPath: input.launch.repositoryIdentity.rootPath,
      }),
    );
    if (mutation._tag === "Failure") return unknownSettlement(mutation.failure);
    return yield* inspectRemovalOutcome({
      ...input,
      commandSucceeded: successfulGit(mutation.success),
    });
  },
);

const removeWorktree = Effect.fn("ExecutionWorktree.removeManaged")(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.fn.Return<ExecutionWorktreeSettlement> {
  const owner = gitOwner(
    launch.operation.commandId,
    launch.operation.workspaceId,
  );
  const preflight = yield* inspectRemovalPreflight(services, launch, owner);
  if (preflight.kind === "settled") return preflight.settlement;
  if (launch.ownershipKind === "imported") {
    return { identity: preflight.identity, state: "succeeded" };
  }
  return yield* removeOwnedWorktree({
    identity: preflight.identity,
    launch,
    owner,
    services,
  });
});

const executeLaunch = (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.Effect<ExecutionWorktreeSettlement> => {
  switch (launch.kind) {
    case "create":
      return createWorktree(services, launch);
    case "import":
      return importWorktree(services, launch);
    case "remove":
      return removeWorktree(services, launch);
  }
};

const resultWithOperation = <
  TResult extends { readonly operation: ExecutionWorktreeOperation },
>(
  result: TResult,
  operation: ExecutionWorktreeOperation,
): TResult => ({ ...result, operation });

const refreshMutationProjection = Effect.fn(
  "ExecutionWorktree.refreshMutationProjection",
)(function* <
  TResult extends ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult,
>(
  services: WorktreeServices,
  prepared: TResult,
  operation: ExecutionWorktreeOperation,
) {
  if (operation.state !== "succeeded") {
    return resultWithOperation(prepared, operation);
  }
  const status = yield* services.database.showExecutionWorktreeStatus(
    operation.workspaceId,
  );
  return {
    ...prepared,
    checkoutFolder: status.checkoutFolder,
    operation,
    workspace: status.workspace,
  };
});

const dispatchPrepared = Effect.fn("ExecutionWorktree.dispatchPrepared")(
  function* <
    TResult extends
      | ExecutionWorktreeCreateResult
      | ExecutionWorktreeImportResult
      | ExecutionWorktreeRemoveApplyResult,
  >(
    services: WorktreeServices,
    prepared: TResult,
  ): Effect.fn.Return<TResult, NodeRuntimeError> {
    const claim =
      yield* services.database.claimPreparedExecutionWorktreeOperation(
        prepared.operation.id,
      );
    if (claim.kind !== "claimed") {
      return resultWithOperation(prepared, claim.operation);
    }
    const settlement = yield* executeLaunch(services, claim.launch);
    const operation = yield* services.database.settleExecutionWorktreeOperation(
      prepared.operation.id,
      settlement,
    );
    if ("workspace" in prepared) {
      return (yield* refreshMutationProjection(
        services,
        prepared,
        operation,
      )) as TResult;
    }
    return resultWithOperation(prepared, operation);
  },
);

const settleInterruptedDispatch = (
  services: WorktreeServices,
  operationId: string,
) =>
  services.database
    .settleExecutionWorktreeOperation(operationId, {
      state: "outcome_unknown",
    })
    .pipe(Effect.ignore);

const guardedDispatch = <
  TResult extends
    | ExecutionWorktreeCreateResult
    | ExecutionWorktreeImportResult
    | ExecutionWorktreeRemoveApplyResult,
>(
  services: WorktreeServices,
  prepared: TResult,
): Effect.Effect<TResult, NodeRuntimeError> =>
  Effect.onExit(dispatchPrepared(services, prepared), (exit) =>
    Exit.isSuccess(exit)
      ? Effect.void
      : settleInterruptedDispatch(services, prepared.operation.id),
  );

const create = Effect.fn("ExecutionWorktree.create")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeCreateParameters,
  actorId?: string,
) {
  const prepared = yield* services.database.prepareExecutionWorktreeCreate({
    ...(actorId === undefined ? {} : { actorId }),
    parameters,
    requestDigest: executionWorktreeCreateRequestDigest(parameters),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});

const importExisting = Effect.fn("ExecutionWorktree.import")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeImportParameters,
) {
  const identity = yield* inspectWorktree(
    services,
    parameters.rootPath,
    gitOwner(parameters.commandId),
  );
  const prepared = yield* services.database.prepareExecutionWorktreeImport({
    identity,
    parameters,
    requestDigest: executionWorktreeImportRequestDigest(parameters),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});

const storedPathLifecycle = (
  stored: ExecutionWorktreeStoredIdentity,
  path: Effect.Success<ReturnType<typeof observePath>>,
): "missing" | "moved" | "ready" => {
  if (path.state === "missing") return "missing";
  if (
    path.metadata.dev !== stored.rootIdentity.device ||
    path.metadata.ino !== stored.rootIdentity.inode
  ) {
    return "moved";
  }
  return "ready";
};

const inspectStoredObservation = Effect.fn(
  "ExecutionWorktree.inspectStoredObservation",
)(function* (
  services: WorktreeServices,
  stored: ExecutionWorktreeStoredIdentity,
) {
  const inspected = yield* Effect.result(
    inspectKnownWorktree(
      services,
      stored,
      gitOwner(stored.instanceId, stored.workspaceId),
    ),
  );
  if (inspected._tag === "Success") {
    return { identity: inspected.success, state: "ready" } as const;
  }
  if (inspected.failure.code === "repository_invalid") {
    return { state: "moved" } as const;
  }
  return yield* Effect.fail(inspected.failure);
});

const observeStoredWorktree = Effect.fn("ExecutionWorktree.observeStored")(
  function* (services: WorktreeServices, workspaceId: string) {
    const stored =
      yield* services.database.readExecutionWorktreeIdentity(workspaceId);
    if (stored.lifecycleState !== "ready") return stored;
    const lifecycle = storedPathLifecycle(
      stored,
      yield* observePath(stored.rootPath),
    );
    const observation =
      lifecycle === "ready"
        ? yield* inspectStoredObservation(services, stored)
        : ({ state: lifecycle } as const);
    return yield* services.database.recordExecutionWorktreeObservation(
      workspaceId,
      observation,
    );
  },
);

const status = Effect.fn("ExecutionWorktree.status")(function* (
  services: WorktreeServices,
  workspaceId: string,
): Effect.fn.Return<ExecutionWorktreeStatusResult, NodeRuntimeError> {
  const current =
    yield* services.database.showExecutionWorktreeStatus(workspaceId);
  if (current.instance !== undefined) {
    yield* observeStoredWorktree(services, workspaceId);
  }
  return yield* services.database.showExecutionWorktreeStatus(workspaceId);
});

const planRemove = Effect.fn("ExecutionWorktree.planRemove")(function* (
  services: WorktreeServices,
  workspaceId: string,
): Effect.fn.Return<ExecutionWorktreeRemovePlanResult, NodeRuntimeError> {
  yield* observeStoredWorktree(services, workspaceId);
  return yield* services.database.planExecutionWorktreeRemove(workspaceId);
});

/** `unreferencedOnly` keeps the checkout when a Session uses the Workspace, checked as the removal commits. */
type WorktreeRemoveOptions = { readonly unreferencedOnly?: boolean };

const remove = Effect.fn("ExecutionWorktree.remove")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeRemoveApplyParameters,
  options: WorktreeRemoveOptions = {},
) {
  const prepared = yield* services.database.prepareExecutionWorktreeRemove({
    parameters,
    requestDigest: executionWorktreeRemoveRequestDigest(parameters),
    ...(options.unreferencedOnly === true ? { unreferencedOnly: true } : {}),
  });
  return prepared.operation.state === "prepared"
    ? yield* guardedDispatch(services, prepared)
    : prepared;
});

type ClaimedCheckpoint = Extract<
  Effect.Success<
    ReturnType<WorktreeDatabase["claimPreparedExecutionWorktreeCheckpoint"]>
  >,
  { readonly kind: "claimed" }
>;

const checkpointInspectionFailure = (
  error: NodeRuntimeError,
): ExecutionWorktreeCheckpointSettlement =>
  [
    "repository_unavailable",
    "resource_cleanup_failed",
    "transport_failed",
  ].includes(error.code)
    ? { state: "outcome_unknown" }
    : { failure: "identity_changed", state: "failed" };

const exactCheckpointIdentity = (
  claim: ClaimedCheckpoint,
  identity: ImportedWorktreeIdentity,
): boolean =>
  identity.rootIdentity.device === claim.launch.rootIdentity.device &&
  identity.rootIdentity.inode === claim.launch.rootIdentity.inode &&
  identity.gitDirectory === claim.launch.gitDirectory &&
  identity.gitDirectoryIdentity.device ===
    claim.launch.gitDirectoryIdentity.device &&
  identity.gitDirectoryIdentity.inode ===
    claim.launch.gitDirectoryIdentity.inode &&
  identity.gitCommonDirectory === claim.launch.gitCommonDirectory &&
  identity.gitCommonDirectoryIdentity.device ===
    claim.launch.gitCommonDirectoryIdentity.device &&
  identity.gitCommonDirectoryIdentity.inode ===
    claim.launch.gitCommonDirectoryIdentity.inode &&
  identity.headRevision === claim.launch.sourceRevision;

const successfulCheckpoint = (
  identity: ImportedWorktreeIdentity,
): ExecutionWorktreeCheckpointSettlement => {
  const material = Buffer.from(
    JSON.stringify({
      kind: "clean-git",
      sourceRevision: identity.headRevision,
    }),
    "utf8",
  );
  return {
    byteLength: material.byteLength,
    contentDigest: `sha256:${createHash("sha256").update(material).digest("hex")}`,
    sourceRevision: identity.headRevision,
    state: "succeeded",
  };
};

const checkpointSettlement = Effect.fn(
  "ExecutionWorktree.checkpointSettlement",
)(function* (
  services: WorktreeServices,
  claim: ClaimedCheckpoint,
): Effect.fn.Return<ExecutionWorktreeCheckpointSettlement> {
  if (claim.launch.dirty) return { failure: "worktree_dirty", state: "failed" };
  const inspected = yield* Effect.result(
    inspectKnownWorktree(
      services,
      claim.launch,
      gitOwner(
        claim.launch.operation.commandId,
        claim.launch.operation.workspaceId,
      ),
    ),
  );
  if (inspected._tag === "Failure") {
    return checkpointInspectionFailure(inspected.failure);
  }
  if (!exactCheckpointIdentity(claim, inspected.success)) {
    return { failure: "identity_changed", state: "failed" };
  }
  return inspected.success.dirty
    ? { failure: "worktree_dirty", state: "failed" }
    : successfulCheckpoint(inspected.success);
});

const dispatchCheckpoint = Effect.fn("ExecutionWorktree.dispatchCheckpoint")(
  function* (
    services: WorktreeServices,
    prepared: ExecutionWorktreeCheckpointCreateResult,
  ): Effect.fn.Return<
    ExecutionWorktreeCheckpointCreateResult,
    NodeRuntimeError
  > {
    const claim =
      yield* services.database.claimPreparedExecutionWorktreeCheckpoint(
        prepared.operation.id,
      );
    if (claim.kind !== "claimed") {
      return { ...prepared, operation: claim.operation };
    }
    const settlement = yield* checkpointSettlement(services, claim);
    const operation =
      yield* services.database.settleExecutionWorktreeCheckpoint(
        prepared.operation.id,
        settlement,
      );
    if (operation.state !== "succeeded") return { ...prepared, operation };
    const shown = yield* services.database.showExecutionWorktreeCheckpoint(
      operation.checkpointId,
    );
    return { ...prepared, checkpoint: shown.checkpoint, operation };
  },
);

const checkpoint = Effect.fn("ExecutionWorktree.checkpoint")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeCheckpointCreateParameters,
): Effect.fn.Return<ExecutionWorktreeCheckpointCreateResult, NodeRuntimeError> {
  const prepared = yield* services.database.prepareExecutionWorktreeCheckpoint({
    parameters,
    requestDigest: executionWorktreeCheckpointRequestDigest(parameters),
  });
  if (prepared.operation.state !== "prepared") return prepared;
  return yield* Effect.onExit(dispatchCheckpoint(services, prepared), (exit) =>
    Exit.isSuccess(exit)
      ? Effect.void
      : services.database
          .settleExecutionWorktreeCheckpoint(prepared.operation.id, {
            state: "outcome_unknown",
          })
          .pipe(Effect.ignore),
  );
});

type TerminalReconciliation = Extract<
  ExecutionWorktreeSettlement,
  { readonly state: "failed" | "succeeded" }
>;
type ReconciliationObservation = Option.Option<TerminalReconciliation>;

const reconcileCreateOrImport = Effect.fn(
  "ExecutionWorktree.reconcileCreateOrImport",
)(function* (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
  owner: GitOwner,
): Effect.fn.Return<ReconciliationObservation> {
  const observed = yield* inspectCreateOutcome(services, launch, owner);
  return observed.state === "failed" || observed.state === "succeeded"
    ? Option.some(observed)
    : Option.none();
});

const reconcileRemove = Effect.fn("ExecutionWorktree.reconcileRemove")(
  function* (
    services: WorktreeServices,
    launch: ExecutionWorktreeLaunch,
    owner: GitOwner,
  ): Effect.fn.Return<ReconciliationObservation> {
    const stored = yield* Effect.result(
      services.database.readExecutionWorktreeIdentity(
        launch.operation.workspaceId,
      ),
    );
    if (stored._tag === "Failure") return Option.none();
    const path = yield* Effect.result(observePath(launch.plannedPath));
    const listed = yield* Effect.result(
      worktreeListed(services, launch, owner),
    );
    if (
      path._tag === "Success" &&
      path.success.state === "missing" &&
      listed._tag === "Success" &&
      !listed.success
    ) {
      return Option.some({ identity: stored.success, state: "succeeded" });
    }
    return path._tag === "Success" && path.success.state === "present"
      ? Option.some(failedSettlement("worktree_active"))
      : Option.none();
  },
);

const reconcileSettlement = (
  services: WorktreeServices,
  launch: ExecutionWorktreeLaunch,
): Effect.Effect<ReconciliationObservation> => {
  if (launch.operation.state !== "outcome_unknown") {
    return Effect.succeed(Option.none());
  }
  const owner = gitOwner(
    launch.operation.commandId,
    launch.operation.workspaceId,
  );
  return launch.kind === "remove"
    ? reconcileRemove(services, launch, owner)
    : reconcileCreateOrImport(services, launch, owner);
};

const reconcile = Effect.fn("ExecutionWorktree.reconcile")(function* (
  services: WorktreeServices,
  parameters: ExecutionWorktreeReconcileParameters,
  actorId?: string,
): Effect.fn.Return<ExecutionWorktreeReconcileResult, NodeRuntimeError> {
  const launch = yield* services.database.readExecutionWorktreeLaunch(
    parameters.operationId,
  );
  const observation = yield* reconcileSettlement(services, launch);
  return yield* services.database.reconcileExecutionWorktreeOperation({
    ...(actorId === undefined ? {} : { actorId }),
    parameters,
    requestDigest: executionWorktreeReconcileRequestDigest(parameters),
    ...(Option.isNone(observation) ? {} : { settlement: observation.value }),
  });
});

const worktreeServices = (input: WorktreeAdapterInput): WorktreeServices => ({
  ...input,
  worktreeCommands: Semaphore.makeUnsafe(1),
});

export const makeExecutionWorktreeGitAdapter = (
  input: WorktreeAdapterInput,
) => {
  const services = worktreeServices(input);
  return ExecutionWorktreeGitAdapter.of({
    checkpoint: (parameters) => checkpoint(services, parameters),
    create: (parameters, actorId) => create(services, parameters, actorId),
    import: (parameters) => importExisting(services, parameters),
    planRemove: (workspaceId) => planRemove(services, workspaceId),
    reconcile: (parameters, actorId) =>
      reconcile(services, parameters, actorId),
    remove: (parameters, options) => remove(services, parameters, options),
    showCheckpoint: (checkpointId) =>
      services.database.showExecutionWorktreeCheckpoint(checkpointId),
    status: (workspaceId) => status(services, workspaceId),
  });
};

export class ExecutionWorktreeGitAdapter extends Context.Service<
  ExecutionWorktreeGitAdapter,
  {
    readonly checkpoint: (
      parameters: ExecutionWorktreeCheckpointCreateParameters,
    ) => Effect.Effect<
      ExecutionWorktreeCheckpointCreateResult,
      NodeRuntimeError
    >;
    /** Receipts name `actorId`, the operator when absent. */
    readonly create: (
      parameters: ExecutionWorktreeCreateParameters,
      actorId?: string,
    ) => Effect.Effect<ExecutionWorktreeCreateResult, NodeRuntimeError>;
    readonly import: (
      parameters: ExecutionWorktreeImportParameters,
    ) => Effect.Effect<ExecutionWorktreeImportResult, NodeRuntimeError>;
    readonly planRemove: (
      workspaceId: string,
    ) => Effect.Effect<ExecutionWorktreeRemovePlanResult, NodeRuntimeError>;
    /** Receipts name `actorId`, the operator when absent. */
    readonly reconcile: (
      parameters: ExecutionWorktreeReconcileParameters,
      actorId?: string,
    ) => Effect.Effect<ExecutionWorktreeReconcileResult, NodeRuntimeError>;
    readonly remove: (
      parameters: ExecutionWorktreeRemoveApplyParameters,
      options?: WorktreeRemoveOptions,
    ) => Effect.Effect<ExecutionWorktreeRemoveApplyResult, NodeRuntimeError>;
    readonly showCheckpoint: (
      checkpointId: string,
    ) => Effect.Effect<ExecutionWorktreeCheckpointShowResult, NodeRuntimeError>;
    readonly status: (
      workspaceId: string,
    ) => Effect.Effect<ExecutionWorktreeStatusResult, NodeRuntimeError>;
  }
>()("@maiaos/node/execution/ExecutionWorktreeGitAdapter") {
  static readonly layer = (input: WorktreeAdapterInput) =>
    Layer.succeed(
      ExecutionWorktreeGitAdapter,
      makeExecutionWorktreeGitAdapter(input),
    );
}

export const executionWorktreeGitAdapterInternals = {
  branchExists,
  checkpointSettlement,
  /** Dispatches as the adapter does, with a fresh worktree command slot per call. */
  dispatchPrepared: <
    TResult extends
      | ExecutionWorktreeCreateResult
      | ExecutionWorktreeImportResult
      | ExecutionWorktreeRemoveApplyResult,
  >(
    input: WorktreeAdapterInput,
    prepared: TResult,
  ) => dispatchPrepared(worktreeServices(input), prepared),
  inspectCreateOutcome,
  observeStoredWorktree,
  requireManagedRoot,
  worktreeListed,
} as const;
