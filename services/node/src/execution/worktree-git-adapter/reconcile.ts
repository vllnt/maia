import type {
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
} from "@maiaos/protocol/execution-candidate";
import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { executionWorktreeReconcileRequestDigest } from "../request-digest/index.js";
import type {
  ExecutionWorktreeLaunch,
  ExecutionWorktreeSettlement,
} from "../storage/index.js";

import { failedSettlement, inspectCreateOutcome } from "./launch-outcomes.js";
import {
  type GitOwner,
  observePath,
  type WorktreeServices,
} from "./worktree-git-adapter.js";
import { gitOwner, worktreeListed } from "./worktree-inspection.js";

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

export const reconcile = Effect.fn("ExecutionWorktree.reconcile")(function* (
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
