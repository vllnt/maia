import { createHash } from "node:crypto";

import type {
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
} from "@maiaos/protocol/execution-candidate";
import { Effect, Exit } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { executionWorktreeCheckpointRequestDigest } from "../request-digest/index.js";
import type {
  ExecutionWorktreeCheckpointSettlement,
  ImportedWorktreeIdentity,
} from "../storage/index.js";

import type {
  WorktreeDatabase,
  WorktreeServices,
} from "./worktree-git-adapter.js";
import { gitOwner, inspectKnownWorktree } from "./worktree-inspection.js";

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

export const checkpointSettlement = Effect.fn(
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

export const checkpoint = Effect.fn("ExecutionWorktree.checkpoint")(function* (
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
