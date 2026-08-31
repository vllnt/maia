import { createHash } from "node:crypto";

import type { CommandReceipt } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import type { InstalledHarnessScannerService } from "../harness/installed/scan.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type { ProcessResourceManagerService } from "../runtime/process/resource/contract.js";
import {
  type DarwinVouchedTargetLease,
  inspectDarwinVouchedTarget,
  retainDarwinVouchedAuthorizationTarget,
  verifyRetainedDarwinVouchedTargetPath,
} from "../runtime/process/resource/darwin-vouch-policy.js";
import {
  type AuthorizationProjection,
  CODEX_OWNER_KINDS,
  type CodexIntegrationPlanRecord,
  type CodexIntegrationPlanTarget,
} from "../runtime/process/resource/integration-authorization/index.js";
import {
  hasCodexAuthorizationRevocation,
  processResourceManagerRevokeCodexAuthorization,
} from "../runtime/process/resource/internal-spawn.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

const maximumPlanAndStatusRequestsPerActor = 4;
const planAndStatusAdmissions = new WeakMap<
  ProcessResourceManagerService,
  Semaphore.Semaphore
>();

export const codexIntegrationRuntimePolicy = Object.freeze({
  adapterVersion: "codex-app-server-v1",
  ownerKinds: CODEX_OWNER_KINDS,
  sandboxPolicyRevision: "adr-009-codex-sandbox-v1",
  vouchPolicyRevision: "adr-009-codex-vouch-v1",
});

export type IntegrationAuthorizationApplication = {
  readonly database: NodeDatabaseResource;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly manager: ProcessResourceManagerService;
};

const planAndStatusAdmission = (
  manager: ProcessResourceManagerService,
): Semaphore.Semaphore => {
  const existing = planAndStatusAdmissions.get(manager);
  if (existing !== undefined) return existing;
  const created = Semaphore.makeUnsafe(maximumPlanAndStatusRequestsPerActor);
  planAndStatusAdmissions.set(manager, created);
  return created;
};

export const withPlanAndStatusAdmission = <TValue>(
  application: IntegrationAuthorizationApplication,
  operation: Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> => {
  const semaphore = planAndStatusAdmission(application.manager);
  return Effect.acquireUseRelease(
    Semaphore.takeIfAvailable(semaphore, 1).pipe(
      Effect.flatMap((admitted) =>
        admitted
          ? Effect.succeed(true)
          : Effect.fail(
              makeNodeRuntimeError(
                "saturated",
                "The integration authorization request limit is saturated.",
                true,
              ),
            ),
      ),
    ),
    () => operation,
    () => Semaphore.release(semaphore, 1),
  );
};

const integrationUnavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The closed-catalog Codex integration target is unavailable.",
  );

export const requireDarwinIntegrationAuthorization = (): Effect.Effect<
  void,
  NodeRuntimeError
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Codex integration authorization is unsupported on this platform.",
        ),
      );

const policyStale = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Codex integration plan policy revision is stale.",
    true,
  );

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const planIdFor = (commandId: string, target: CodexIntegrationPlanTarget) =>
  `plan_codex_${sha256(JSON.stringify({ commandId, target })).slice(0, 48)}`;

const settlementCommandIdFor = (commandId: string): string =>
  `ia.remove.settle.${sha256(commandId).slice(0, 48)}`;

const settlementRequestDigestFor = (
  commandId: string,
  outcome: "cleanup_unknown" | "revoked",
): string => sha256(JSON.stringify({ commandId, outcome }));

const inspectResolvedCodex = Effect.fn(
  "IntegrationAuthorization.inspectResolvedCodex",
)(function* (installedHarnesses: InstalledHarnessScannerService) {
  const resolve = installedHarnesses.resolveCodexForAuthorization;
  if (resolve === undefined)
    return yield* Effect.fail(integrationUnavailable());
  const resolution = yield* resolve();
  if (resolution.state !== "resolved")
    return yield* Effect.fail(integrationUnavailable());
  const identity = yield* inspectDarwinVouchedTarget(
    resolution.executable.path,
  );
  if (
    identity.device !== resolution.executable.device ||
    identity.inode !== resolution.executable.inode ||
    identity.sizeBytes !== resolution.executable.sizeBytes
  ) {
    return yield* Effect.fail(integrationUnavailable());
  }
  return identity;
});

const targetFromIdentity = (
  identity: Effect.Success<ReturnType<typeof inspectDarwinVouchedTarget>>,
): CodexIntegrationPlanTarget => ({
  adapterVersion: codexIntegrationRuntimePolicy.adapterVersion,
  executableIdentity: {
    device: identity.device,
    inode: identity.inode,
    sizeBytes: identity.sizeBytes,
  },
  executablePath: identity.path,
  executableSha256: identity.sha256,
  ownerKinds: codexIntegrationRuntimePolicy.ownerKinds,
  sandboxPolicyRevision: codexIntegrationRuntimePolicy.sandboxPolicyRevision,
  vouchPolicyRevision: codexIntegrationRuntimePolicy.vouchPolicyRevision,
});

const targetFromResolvedCodex = Effect.fn(
  "IntegrationAuthorization.resolveCodexTarget",
)(function* (installedHarnesses: InstalledHarnessScannerService) {
  return targetFromIdentity(yield* inspectResolvedCodex(installedHarnesses));
});

const targetPolicyIsCurrent = (target: CodexIntegrationPlanTarget): boolean =>
  target.adapterVersion === codexIntegrationRuntimePolicy.adapterVersion &&
  target.sandboxPolicyRevision ===
    codexIntegrationRuntimePolicy.sandboxPolicyRevision &&
  target.vouchPolicyRevision ===
    codexIntegrationRuntimePolicy.vouchPolicyRevision &&
  target.ownerKinds.length ===
    codexIntegrationRuntimePolicy.ownerKinds.length &&
  codexIntegrationRuntimePolicy.ownerKinds.every((ownerKind) =>
    target.ownerKinds.includes(ownerKind),
  );

const planTargetExpectation = (plan: CodexIntegrationPlanRecord) => ({
  adapter: "codex" as const,
  adapterVersion: plan.target.adapterVersion,
  executablePath: plan.target.executablePath,
  ownerKinds: plan.target.ownerKinds,
  sandboxPolicyRevision: plan.target.sandboxPolicyRevision,
  sha256: plan.target.executableSha256,
  vouchPolicyRevision: plan.target.vouchPolicyRevision,
});

const retainedTargetMatchesPlan = (
  lease: DarwinVouchedTargetLease,
  plan: CodexIntegrationPlanRecord,
): boolean =>
  lease.identity.device.toString() === plan.target.executableIdentity.device &&
  lease.identity.inode.toString() === plan.target.executableIdentity.inode &&
  lease.identity.size.toString() === plan.target.executableIdentity.sizeBytes;

const requireCurrentPlanPolicy = (
  plan: CodexIntegrationPlanRecord,
): Effect.Effect<void, NodeRuntimeError> =>
  targetPolicyIsCurrent(plan.target) ? Effect.void : Effect.fail(policyStale());

export const planCodexIntegration = Effect.fn(
  "IntegrationAuthorization.planCodex",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<CodexIntegrationPlanRecord, NodeRuntimeError> {
  const target = yield* targetFromResolvedCodex(application.installedHarnesses);
  return yield* application.database.createCodexIntegrationPlan({
    ...input,
    planId: planIdFor(input.commandId, target),
    target,
  });
});

const readRequiredPlan = Effect.fn("IntegrationAuthorization.readRequiredPlan")(
  function* (database: NodeDatabaseResource, planId: string) {
    const plan = yield* database.readCodexIntegrationPlan(planId);
    if (plan !== undefined) return plan;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "The Codex integration plan was not found.",
      ),
    );
  },
);

export type AppliedCodexIntegration = {
  readonly authorization: AuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
  readonly recordedAt: string;
};

type ApplyCodexInput = {
  readonly commandId: string;
  readonly planId: string;
  readonly requestDigest: string;
};

const replayCodexApply = Effect.fn("IntegrationAuthorization.replayCodexApply")(
  function* (
    database: NodeDatabaseResource,
    input: ApplyCodexInput,
  ): Effect.fn.Return<AppliedCodexIntegration | undefined, NodeRuntimeError> {
    const existing = yield* database.findCommand({
      actorId: "actor_local_user",
      commandId: input.commandId,
      method: "integration.apply.codex",
      requestDigest: input.requestDigest,
    });
    if (existing === undefined) return undefined;
    return yield* database.applyCodexIntegrationAuthorization({
      ...input,
      policy: codexIntegrationRuntimePolicy,
      verifyTargetIdentity: () => {
        throw makeNodeRuntimeError(
          "storage_corrupt",
          "The integration apply replay attempted a new target effect.",
        );
      },
    });
  },
);

const applyRetainedCodexPlan = (context: {
  readonly database: NodeDatabaseResource;
  readonly input: ApplyCodexInput;
  readonly lease: DarwinVouchedTargetLease;
  readonly plan: CodexIntegrationPlanRecord;
}) => {
  if (!retainedTargetMatchesPlan(context.lease, context.plan))
    return Effect.fail(integrationUnavailable());
  return context.database.applyCodexIntegrationAuthorization({
    ...context.input,
    policy: codexIntegrationRuntimePolicy,
    verifyTargetIdentity: () => {
      verifyRetainedDarwinVouchedTargetPath(context.lease);
    },
  });
};

export const applyCodexIntegration = Effect.fn(
  "IntegrationAuthorization.applyCodex",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: ApplyCodexInput,
): Effect.fn.Return<AppliedCodexIntegration, NodeRuntimeError> {
  const replay = yield* replayCodexApply(application.database, input);
  if (replay !== undefined) return replay;
  const plan = yield* readRequiredPlan(application.database, input.planId);
  yield* requireCurrentPlanPolicy(plan);
  return yield* Effect.scoped(
    retainDarwinVouchedAuthorizationTarget(planTargetExpectation(plan)).pipe(
      Effect.flatMap((lease) =>
        applyRetainedCodexPlan({
          database: application.database,
          input,
          lease,
          plan,
        }),
      ),
    ),
  );
});

export type ShownCodexIntegration =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    };

export const showCodexIntegration = Effect.fn(
  "IntegrationAuthorization.showCodex",
)(function* (
  application: IntegrationAuthorizationApplication,
): Effect.fn.Return<ShownCodexIntegration, NodeRuntimeError> {
  return yield* application.database.showCodexIntegrationAuthorization();
});

const cleanAuthorizedTrees = (
  manager: ProcessResourceManagerService,
  authorizationRevision: string,
) =>
  hasCodexAuthorizationRevocation(manager)
    ? manager[processResourceManagerRevokeCodexAuthorization](
        authorizationRevision,
      ).pipe(Effect.result)
    : Effect.succeed({ _tag: "Failure" as const });

const settleRemoval = (
  database: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly outcome: "cleanup_unknown" | "revoked";
  },
) =>
  database.settleCodexIntegrationRevocation({
    commandId: settlementCommandIdFor(input.commandId),
    outcome: input.outcome,
    requestDigest: settlementRequestDigestFor(input.commandId, input.outcome),
  });

type RevocationStart = Effect.Success<
  ReturnType<NodeDatabaseResource["beginCodexIntegrationRevocation"]>
>;
type RevocationSettlement = Effect.Success<
  ReturnType<NodeDatabaseResource["settleCodexIntegrationRevocation"]>
>;

export type RemovedCodexIntegration = {
  readonly authorization: AuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly invalidatedIssuedPermits: number;
  readonly receipt: CommandReceipt;
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

const removalResult = (
  revoking: RevocationStart,
  settlement: RevocationSettlement,
): RemovedCodexIntegration => ({
  authorization: settlement.authorization,
  delivery: revoking.delivery,
  invalidatedIssuedPermits: revoking.invalidatedIssuedPermits,
  receipt: revoking.receipt,
  recordedAt: revoking.recordedAt,
  remainingUnsettledPermits: settlement.remainingUnsettledPermits,
});

const settleCleanRemoval = Effect.fn(
  "IntegrationAuthorization.settleCleanRemoval",
)(function* (database: NodeDatabaseResource, commandId: string) {
  const revoked = yield* Effect.result(
    settleRemoval(database, { commandId, outcome: "revoked" }),
  );
  if (revoked._tag === "Success") return revoked.success;
  return yield* settleRemoval(database, {
    commandId,
    outcome: "cleanup_unknown",
  });
});

export const removeCodexIntegration = Effect.fn(
  "IntegrationAuthorization.removeCodex",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<RemovedCodexIntegration, NodeRuntimeError> {
  const revoking =
    yield* application.database.beginCodexIntegrationRevocation(input);
  const cleanup = yield* cleanAuthorizedTrees(
    application.manager,
    revoking.authorization.revision,
  );
  const clean = cleanup._tag === "Success" && cleanup.success.state === "clean";
  const settlement = clean
    ? yield* settleCleanRemoval(application.database, input.commandId)
    : yield* settleRemoval(application.database, {
        commandId: input.commandId,
        outcome: "cleanup_unknown",
      });
  return removalResult(revoking, settlement);
});
