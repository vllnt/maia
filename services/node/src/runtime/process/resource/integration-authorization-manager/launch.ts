import { Effect, Exit, Scope } from "effect";

import { takeTurn } from "../../../admission/index.js";
import type { NodeRuntimeError } from "../../../errors/index.js";
import {
  hasAuthorizedSpawn,
  type ProcessLaunchAuthorization,
  type ProcessOwnerKind,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  type ProcessTreeContainment,
  type VendorLaunchAuthorization,
} from "../contract/index.js";
import type { VendorIntegration } from "../integration-authorization/index.js";
import {
  soleManagedPiAuthorization,
  suppliedVendorLaunchAuthorizations,
  vendorIntegrationForOwner,
  vendorLaunchAuthorizationGrant,
} from "../launch/index.js";

import {
  type AuthorizationDatabase,
  type AuthorizationManagerRuntime,
  requireLocalFenceOpen,
  runLifecycleOperation,
  withSerializedDatabase,
} from "./connection.js";
import { launchDenied, managerError, probeLimitReached } from "./errors.js";
import {
  commandScoped,
  dispatchPermit,
  issuePermit,
  type LaunchRequestScope,
  listRecoveryPermits,
  resolveActiveAuthorization,
  type SettlementReason,
  settlePermit,
  startPermit,
  type VendorLaunchOwner,
  type VendorPolicy,
} from "./permits.js";

/** Probes and sign-ins carry a command; Sessions also bind their Session and Workspace. */
const vendorOwner = (
  integration: VendorIntegration,
  owner: ProcessResourceLaunchRequest["owner"],
): owner is ProcessResourceLaunchRequest["owner"] & VendorLaunchOwner => {
  if (vendorIntegrationForOwner(owner.kind) !== integration) return false;
  if (commandScoped(owner.kind)) return owner.commandId !== undefined;
  return (
    owner.commandId !== undefined &&
    owner.sessionId !== undefined &&
    owner.workspaceId !== undefined
  );
};

const policyFromAuthorization = (authorization: {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
}): VendorPolicy => ({
  adapterVersion: authorization.adapterVersion,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

type LaunchPermitContext = {
  readonly authorization: {
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly ProcessOwnerKind[];
    readonly revision: string;
  };
  readonly integration: VendorIntegration;
  readonly permit: {
    readonly fenceId: string;
    readonly id: string;
  };
  readonly policy: VendorPolicy;
  readonly runtime: AuthorizationManagerRuntime;
  /** Runs after each settlement of the permit: it ends a probe's turn. */
  readonly settled: Effect.Effect<void>;
};

const settleLaunchPermit = (
  input: LaunchPermitContext,
  reason: SettlementReason,
) =>
  runLifecycleOperation(input.runtime, (database) =>
    settlePermit(database, {
      integration: input.integration,
      permitId: input.permit.id,
      reason,
    }),
  ).pipe(Effect.ensuring(input.settled));

const startLaunchPermit = (
  input: LaunchPermitContext,
  processTreeId: string,
  containment?: ProcessTreeContainment,
) =>
  runLifecycleOperation(input.runtime, (database) =>
    startPermit(database, {
      ...(containment === undefined ? {} : { containment }),
      integration: input.integration,
      permitId: input.permit.id,
      policy: input.policy,
      processTreeId,
      revision: input.authorization.revision,
    }),
  );

const launchPermitCallbacks = (
  input: LaunchPermitContext,
): Pick<
  VendorLaunchAuthorization,
  "onLaunchFailed" | "onPreparedToStart" | "onTreeSettled"
> => ({
  onLaunchFailed: (reason) => settleLaunchPermit(input, reason),
  onPreparedToStart: (processTreeId, containment) =>
    startLaunchPermit(input, processTreeId, containment),
  onTreeSettled: (reason) => settleLaunchPermit(input, reason),
});

const vendorVouchTarget = (
  input: LaunchPermitContext,
): VendorLaunchAuthorization["vouchTarget"] => ({
  adapter: input.integration,
  adapterVersion: input.policy.adapterVersion,
  executablePath: input.authorization.executablePath,
  ownerKinds: input.authorization.ownerKinds,
  sandboxPolicyRevision: input.policy.sandboxPolicyRevision,
  sha256: input.authorization.executableSha256,
  vouchPolicyRevision: input.policy.vouchPolicyRevision,
});

const launchAuthorizationFromPermit = (
  input: LaunchPermitContext,
): ProcessLaunchAuthorization => {
  const callbacks = launchPermitCallbacks(input);
  return vendorLaunchAuthorizationGrant(input.integration, {
    authorizationRevision: input.authorization.revision,
    fenceId: input.permit.fenceId,
    onLaunchFailed: callbacks.onLaunchFailed,
    onPreparedToStart: callbacks.onPreparedToStart,
    onTreeSettled: callbacks.onTreeSettled,
    permitId: input.permit.id,
    policy: input.policy,
    vouchTarget: vendorVouchTarget(input),
  });
};

const issueAndDispatchPermit = Effect.fn("VendorAuth.issueAndDispatchPermit")(
  function* (
    database: AuthorizationDatabase,
    input: LaunchRequestScope & {
      readonly authorization: LaunchPermitContext["authorization"];
      readonly policy: VendorPolicy;
    },
  ): Effect.fn.Return<LaunchPermitContext["permit"], NodeRuntimeError> {
    const permit = yield* issuePermit(database, input);
    const dispatch = yield* dispatchPermit(database, {
      integration: input.integration,
      permitId: permit.id,
      policy: input.policy,
      revision: input.authorization.revision,
    });
    if (dispatch.state !== "dispatching") {
      return yield* Effect.fail(launchDenied());
    }
    return dispatch;
  },
);

type VendorLaunch = {
  readonly integration: VendorIntegration;
  readonly request: ProcessResourceLaunchRequest;
  readonly settled: LaunchPermitContext["settled"];
};

const authorizeLaunchInDatabase = (
  database: AuthorizationDatabase,
  input: LaunchRequestScope & Pick<LaunchPermitContext, "runtime" | "settled">,
): Effect.Effect<LaunchPermitContext, NodeRuntimeError> =>
  Effect.gen(function* () {
    yield* requireLocalFenceOpen(input.runtime);
    const authorization = yield* resolveActiveAuthorization(database, input);
    const policy = policyFromAuthorization(authorization);
    const permit = yield* issueAndDispatchPermit(database, {
      ...input,
      authorization,
      policy,
    });
    return {
      authorization,
      integration: input.integration,
      permit,
      policy,
      runtime: input.runtime,
      settled: input.settled,
    };
  });

const authorizeVendorLaunch = Effect.fn("VendorAuth.authorizeLaunch")(
  function* (
    runtime: AuthorizationManagerRuntime,
    input: VendorLaunch,
  ): Effect.fn.Return<LaunchPermitContext, NodeRuntimeError> {
    const owner = input.request.owner;
    if (!vendorOwner(input.integration, owner))
      return yield* Effect.fail(launchDenied());
    return yield* withSerializedDatabase(runtime, (database) =>
      authorizeLaunchInDatabase(database, { ...input, owner, runtime }),
    );
  },
);

/**
 * Settles failed the permit of a launch that ended before any start. The base
 * manager refuses some launches before it has a tree to settle (its capacity,
 * the launch authority), and a caller can leave first: such a permit stayed
 * `dispatching`, and counted against its bound, until the next Node start. As
 * in recovery, a dispatching permit never reached START, so no process ran. A
 * permit the manager started or settled is no longer dispatching: it stays the
 * manager's.
 */
const settleUnstartedPermit = (input: LaunchPermitContext) =>
  runLifecycleOperation(input.runtime, (database) =>
    listRecoveryPermits(database, input.authorization.revision).pipe(
      Effect.flatMap((permits) =>
        permits.some(
          ({ id, state }) => id === input.permit.id && state === "dispatching",
        )
          ? settlePermit(database, {
              integration: input.integration,
              permitId: input.permit.id,
              reason: "failed",
            })
          : Effect.void,
      ),
    ),
  ).pipe(Effect.ignore, Effect.ensuring(input.settled));

export const spawnWithVendorAuthorization = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
  input: VendorLaunch,
) =>
  Effect.gen(function* () {
    if (!hasAuthorizedSpawn(manager)) {
      return yield* Effect.fail(
        managerError(
          "The native process manager does not accept private authorization.",
        ),
      );
    }
    return yield* Effect.acquireUseRelease(
      authorizeVendorLaunch(runtime, input),
      (permit) =>
        manager[processResourceManagerAuthorizedSpawn](
          input.request,
          launchAuthorizationFromPermit(permit),
        ),
      (permit, exit) =>
        Exit.isFailure(exit) ? settleUnstartedPermit(permit) : Effect.void,
    );
  });

/**
 * Launches a read's probe in its turn. The turn has its own scope, closed by
 * the settlement that makes the probe's permit terminal, or by a launch that
 * failed or that its caller left: it outlives the read's scope by the moment
 * the tree takes to settle, and nothing else holds it.
 */
export const spawnProbeInTurn = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
  launch: Omit<VendorLaunch, "settled">,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const turn = yield* Scope.make();
      const settled = Scope.close(turn, Exit.void);
      const admitted = yield* restore(takeTurn(runtime.probeTurns)).pipe(
        Scope.provide(turn),
        Effect.onError(() => settled),
      );
      if (!admitted) {
        yield* settled;
        return yield* Effect.fail(probeLimitReached());
      }
      return yield* restore(
        spawnWithVendorAuthorization(manager, runtime, { ...launch, settled }),
      ).pipe(Effect.onError(() => settled));
    }),
  );

/**
 * Whether a private Pi launch passes to the base manager: a Pi RPC owner with
 * its Pi RPC authorization, or a managed Pi owner whose managed Pi
 * authorization is its sole one, and never a vendor authorization. The base
 * manager still checks the launch against that authorization's artifact.
 */
export const privatePiLaunch = (
  request: ProcessResourceLaunchRequest,
  authorization: ProcessLaunchAuthorization | undefined,
): boolean => {
  const { kind } = request.owner;
  if (kind === "pi-managed-session")
    return soleManagedPiAuthorization(authorization) !== undefined;
  return (
    (kind === "pi-rpc-probe" || kind === "pi-rpc-session") &&
    authorization?.piRpc !== undefined &&
    suppliedVendorLaunchAuthorizations(authorization).length === 0
  );
};
