import type { ExecutionWorktreeFailure } from "@maiaos/protocol/execution-candidate";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ExecutionWorktreeLaunch,
  ExecutionWorktreeSettlement,
  ExecutionWorktreeStoredIdentity,
  ImportedWorktreeIdentity,
} from "../storage/index.js";

import {
  type GitOwner,
  observePath,
  requireManagedRoot,
  type WorktreeServices,
} from "./worktree-git-adapter.js";
import {
  branchExists,
  exactLaunchIdentity,
  exactStoredIdentity,
  gitOwner,
  inspectKnownWorktree,
  inspectWorktree,
  runGitResult,
  runWorktreeGit,
  successfulGit,
  worktreeListed,
} from "./worktree-inspection.js";

const unknownSettlement = (
  error: NodeRuntimeError,
): Extract<
  ExecutionWorktreeSettlement,
  { readonly state: "cleanup_unknown" | "outcome_unknown" }
> =>
  error.code === "resource_cleanup_failed"
    ? { state: "cleanup_unknown" }
    : { state: "outcome_unknown" };

export const failedSettlement = (
  failure: ExecutionWorktreeFailure,
): Extract<ExecutionWorktreeSettlement, { readonly state: "failed" }> => ({
  failure,
  state: "failed",
});

export const inspectCreateOutcome = Effect.fn(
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

export const createWorktree = Effect.fn("ExecutionWorktree.createManaged")(
  function* (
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
  },
);

export const importWorktree = Effect.fn("ExecutionWorktree.importManaged")(
  function* (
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
  },
);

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

export const removeWorktree = Effect.fn("ExecutionWorktree.removeManaged")(
  function* (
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
  },
);
