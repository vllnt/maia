import { Clock, Effect, Option, Ref, Semaphore } from "effect";

import { makeTurnAdmission } from "../../../admission/index.js";
import {
  hasAdoption,
  hasAuthorizedSpawn,
  hasCodexAuthorizationRevocation,
  hasIntegrationAuthorizationRevocation,
  hasPiRpcAuthorizationRevocation,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAdopt,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerRevokeCodexAuthorization,
  processResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
  type ProcessResourceManagerService,
} from "../contract/index.js";
import { integrationAuthorizationStoragePolicy } from "../integration-authorization/index.js";
import { vendorIntegrationForOwner } from "../launch/index.js";
import type { ProcessTreeContainmentChecker } from "../tree/index.js";

import {
  type AuthorizationManagerRuntime,
  type HeldConnection,
  releaseHeldConnection,
  withSerializedDatabase,
} from "./connection.js";
import { launchDenied } from "./errors.js";
import {
  privatePiLaunch,
  spawnProbeInTurn,
  spawnWithVendorAuthorization,
} from "./launch.js";
import { recoverUnsettledPermits } from "./recovery.js";

/**
 * Where a read's probe waits for its turn. A probe is one short vendor
 * process per read. The probes that hold a turn at once number what the
 * store lets a probe kind hold unsettled (8), and a turn ends when its
 * durable permit settles, so a probe that got its turn always finds a permit
 * free. A probe past those waits: at most 24 wait, each at most 3 seconds,
 * which serves a burst of reads (a probe lives well under a second) and stays
 * inside the 15 seconds a client gives a read that launches a vendor process.
 * Past either bound the launch fails `saturated`, so 1,000 reads at once cost
 * 8 processes, 24 waiting fibers for at most 3 seconds, and 968 refusals that
 * touch no storage.
 */
const PROBE_TURNS = {
  places: 24,
  slots: integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerOwnerKind,
  wait: "3 seconds",
} as const;

const piRpcManagerCapabilities = (manager: ProcessResourceManagerService) => {
  const revoke = hasPiRpcAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokePiRpcAuthorization]
    : undefined;
  const spawn = hasAuthorizedSpawn(manager)
    ? manager[processResourceManagerAuthorizedSpawn]
    : undefined;
  return {
    ...(revoke === undefined
      ? {}
      : { [processResourceManagerRevokePiRpcAuthorization]: revoke }),
    ...(spawn === undefined
      ? {}
      : {
          [processResourceManagerAuthorizedSpawn]: (
            request: ProcessResourceLaunchRequest,
            authorization?: ProcessLaunchAuthorization,
          ) =>
            privatePiLaunch(request, authorization)
              ? spawn(request, authorization)
              : Effect.fail(launchDenied()),
        }),
  };
};

const vendorRevocationCapabilities = (
  manager: ProcessResourceManagerService,
) => {
  const revokeCodex = hasCodexAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeCodexAuthorization]
    : undefined;
  const revokeIntegration = hasIntegrationAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeIntegrationAuthorization]
    : undefined;
  return {
    ...(revokeCodex === undefined
      ? {}
      : { [processResourceManagerRevokeCodexAuthorization]: revokeCodex }),
    ...(revokeIntegration === undefined
      ? {}
      : {
          [processResourceManagerRevokeIntegrationAuthorization]:
            revokeIntegration,
        }),
  };
};

/** Taking a kept Terminal back launches nothing, so it needs no authorization and passes through. */
const adoptionCapability = (manager: ProcessResourceManagerService) =>
  hasAdoption(manager)
    ? { [processResourceManagerAdopt]: manager[processResourceManagerAdopt] }
    : {};

const authorizationManagerService = (
  manager: ProcessResourceManagerService,
  runtime: AuthorizationManagerRuntime,
) => ({
  ...adoptionCapability(manager),
  ...piRpcManagerCapabilities(manager),
  ...vendorRevocationCapabilities(manager),
  activeCount: manager.activeCount,
  health: manager.health,
  refresh: manager.refresh,
  spawn: (request: ProcessResourceLaunchRequest) => {
    const integration = vendorIntegrationForOwner(request.owner.kind);
    if (integration === undefined) return manager.spawn(request);
    return request.owner.kind === "codex-probe"
      ? spawnProbeInTurn(manager, runtime, { integration, request })
      : spawnWithVendorAuthorization(manager, runtime, {
          integration,
          request,
          settled: Effect.void,
        });
  },
});

export const withVendorIntegrationDatabase = Effect.fn(
  "VendorAuth.withIntegrationDatabase",
)(function* (input: {
  readonly checkContainment: ProcessTreeContainmentChecker;
  readonly databasePath: string;
  readonly manager: ProcessResourceManagerService;
}) {
  const semaphore = yield* Semaphore.make(1);
  const runtime: AuthorizationManagerRuntime = {
    connection: yield* Effect.acquireRelease(
      Ref.make<HeldConnection>({ database: Option.none(), kept: true }),
      (connection) => semaphore.withPermit(releaseHeldConnection(connection)),
    ),
    databasePath: input.databasePath,
    lifecycleFence: yield* Ref.make(false),
    probeTurns: makeTurnAdmission(PROBE_TURNS),
    semaphore,
  };
  const startedAtMillis = yield* Clock.currentTimeMillis;
  yield* withSerializedDatabase(
    runtime,
    recoverUnsettledPermits({
      checkContainment: input.checkContainment,
      startedAtMillis,
    }),
  );
  return authorizationManagerService(input.manager, runtime);
});
