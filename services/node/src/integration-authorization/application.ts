import { createHash } from "node:crypto";

import type { CommandReceipt } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";

import type { AcpEntry } from "../harness/acp-entry/index.js";
import {
  isSupportedCodexVersion,
  unsupportedCodexVersion,
} from "../harness/codex/index.js";
import type { InstalledHarnessScannerService } from "../harness/installed/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  type CodexAuthorizationCleanup,
  hasCodexAuthorizationRevocation,
  hasIntegrationAuthorizationRevocation,
  processResourceManagerRevokeCodexAuthorization,
  processResourceManagerRevokeIntegrationAuthorization,
  type ProcessResourceManagerService,
} from "../runtime/process/resource/contract/index.js";
import {
  type AuthorizationProjection,
  CLAUDE_CODE_OWNER_KINDS,
  CODEX_OWNER_KINDS,
  type IntegrationPlanRecord,
  type IntegrationPlanTarget,
  MAIA_AGENT_OWNER_KINDS,
  PI_OWNER_KINDS,
  type VendorIntegration,
  vendorIntegrationDescriptor,
  type VendorOwnerKind,
} from "../runtime/process/resource/integration-authorization/index.js";
import {
  type DarwinVouchedTargetIdentity,
  type DarwinVouchedTargetLease,
  inspectDarwinVouchedTarget,
  retainDarwinVouchedAuthorizationTarget,
  verifyRetainedDarwinVouchedTargetPath,
} from "../runtime/process/resource/launch/index.js";
import { currentNativeHostPlatform } from "../runtime/process/resource/native-host/artifact/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import {
  type ClaudeCodeExecutableSource,
  snapshotClaudeCodeExecutable,
} from "./claude-code-executable.js";
import {
  type AcpExecutableProvenanceOptions,
  acpVouchPolicyRevision,
  resolveAcpExecutable,
} from "./executables/index.js";
import {
  type PiRpcIntegration,
  resolvePiRpcExecutable,
} from "./executables/index.js";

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

export const claudeCodeIntegrationRuntimePolicy = Object.freeze({
  adapterVersion: "claude-agent-sdk-v1",
  ownerKinds: CLAUDE_CODE_OWNER_KINDS,
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
});

/** maia-agent launches the approved `maia` as `maia agent --rpc` for reading Sessions (D-447). */
export const maiaAgentIntegrationRuntimePolicy = Object.freeze({
  adapterVersion: "maia-agent-rpc-v1",
  ownerKinds: MAIA_AGENT_OWNER_KINDS,
  sandboxPolicyRevision: "d-447-maia-agent-read-v1",
  vouchPolicyRevision: "d-447-maia-agent-vouch-v1",
});

/** pi launches the approved `pi` as `pi --mode rpc` with Maia's extension for reading Sessions (D-447). */
export const piIntegrationRuntimePolicy = Object.freeze({
  adapterVersion: "pi-rpc-v1",
  ownerKinds: PI_OWNER_KINDS,
  sandboxPolicyRevision: "d-447-pi-read-v1",
  vouchPolicyRevision: "d-447-pi-vouch-v1",
});

export type IntegrationAuthorizationApplication = {
  /** Optional provenance check overrides for ACP binary inspection tests. */
  readonly acpProvenance?: AcpExecutableProvenanceOptions;
  /** Where Claude Code planning finds and snapshots `claude`; absent disables it. */
  readonly claudeCode?: ClaudeCodeExecutableSource;
  /**
   * What `--version` of the Codex at a path prints within its deadline; none
   * when it hangs, fails or prints no version. Absent refuses Codex plans.
   */
  readonly codexVersion?: (
    path: string,
  ) => Effect.Effect<Option.Option<string>>;
  readonly database: NodeDatabaseResource;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly manager: ProcessResourceManagerService;
  /** Clears cached availability state when a person explicitly rereads status (S5). */
  readonly onIntegrationStatusRead?: (
    integration: VendorIntegration,
  ) => Effect.Effect<void>;
  /** The PATH maia-agent, pi and ACP planning search for their commands; absent disables them. */
  readonly searchPath?: string;
};

type VendorRuntimePolicy = {
  readonly adapterVersion: string;
  readonly ownerKinds: readonly VendorOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

type VendorDatabase<TIntegration extends VendorIntegration> = {
  readonly apply: NodeDatabaseResource["applyCodexIntegrationAuthorization"];
  readonly beginRevocation: NodeDatabaseResource["beginCodexIntegrationRevocation"];
  readonly createPlan: (input: {
    readonly commandId: string;
    readonly planId: string;
    readonly requestDigest: string;
    readonly target: IntegrationPlanTarget;
  }) => Effect.Effect<IntegrationPlanRecord<TIntegration>, NodeRuntimeError>;
  readonly readPlan: (
    planId: string,
  ) => Effect.Effect<
    IntegrationPlanRecord<TIntegration> | undefined,
    NodeRuntimeError
  >;
  readonly settleRevocation: NodeDatabaseResource["settleCodexIntegrationRevocation"];
  readonly show: NodeDatabaseResource["showCodexIntegrationAuthorization"];
};

/** Everything that differs between vendor integrations; every vendor reuses the flows below. */
export type VendorIntegrationApplication<
  TIntegration extends VendorIntegration,
> = {
  readonly database: (
    database: NodeDatabaseResource,
  ) => VendorDatabase<TIntegration>;
  readonly integration: TIntegration;
  readonly label: string;
  readonly policy: VendorRuntimePolicy;
  readonly resolveTarget: (
    application: IntegrationAuthorizationApplication,
  ) => Effect.Effect<DarwinVouchedTargetIdentity, NodeRuntimeError>;
  /** Terminates this vendor's live trees; fails when the manager cannot. */
  readonly revokeTrees: (
    manager: ProcessResourceManagerService,
    authorizationRevision: string,
  ) => Effect.Effect<CodexAuthorizationCleanup, NodeRuntimeError>;
};

const revocationUnavailable = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The process manager cannot revoke integration process trees.",
    ),
  );

/** Terminates one integration's live trees through the manager's generic revocation. */
const revokeIntegrationTrees =
  (integration: VendorIntegration) =>
  (manager: ProcessResourceManagerService, authorizationRevision: string) =>
    hasIntegrationAuthorizationRevocation(manager)
      ? manager[processResourceManagerRevokeIntegrationAuthorization]({
          authorizationRevision,
          integration,
        })
      : revocationUnavailable();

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
              makeSaturatedError(
                "admission",
                "The integration authorization request limit is saturated.",
              ),
            ),
      ),
    ),
    () => operation,
    () => Semaphore.release(semaphore, 1),
  );
};

const integrationUnavailable = (label: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `The closed-catalog ${label} integration target is unavailable.`,
  );

/** The platform table says where a person can approve vendor executables. */
export const requirePlatformIntegrationAuthorization = (
  label: string,
): Effect.Effect<void, NodeRuntimeError> =>
  currentNativeHostPlatform()?.vendorIntegrations === true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `${label} integration authorization is unsupported on this platform.`,
        ),
      );

const policyStale = (label: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The ${label} integration plan policy revision is stale.`,
    true,
  );

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const planIdFor = (
  integration: VendorIntegration,
  input: { readonly commandId: string; readonly target: IntegrationPlanTarget },
) =>
  `plan_${integration.replaceAll("-", "_")}_${sha256(JSON.stringify(input)).slice(0, 48)}`;

const settlementCommandIdFor = (commandId: string): string =>
  `ia.remove.settle.${sha256(commandId).slice(0, 48)}`;

const settlementRequestDigestFor = (
  commandId: string,
  outcome: "cleanup_unknown" | "revoked",
): string => sha256(JSON.stringify({ commandId, outcome }));

/**
 * Refuses a Codex that is older than the oldest app-server protocol Maia
 * qualified, or that reports no version in time, before a person approves
 * a target every Session would refuse. The plan runs `codex --version` for
 * that, so the caller checks the file again afterwards.
 */
const requireSupportedCodex = Effect.fn(
  "IntegrationAuthorization.requireSupportedCodex",
)(function* (application: IntegrationAuthorizationApplication, path: string) {
  if (application.codexVersion === undefined)
    return yield* Effect.fail(integrationUnavailable("Codex"));
  const version = yield* application.codexVersion(path);
  if (Option.isNone(version))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "Codex reported no version Maia can read. Check that 'codex --version' prints one, then plan again.",
      ),
    );
  if (!isSupportedCodexVersion(version.value))
    return yield* Effect.fail(unsupportedCodexVersion());
});

/**
 * Whether two inspections saw the same file: the plan approves the bytes it
 * hashed, so a file replaced while `--version` ran is not the one approved.
 */
const sameTarget = (
  before: DarwinVouchedTargetIdentity,
  after: DarwinVouchedTargetIdentity,
): boolean =>
  before.device === after.device &&
  before.inode === after.inode &&
  before.sizeBytes === after.sizeBytes &&
  before.sha256 === after.sha256;

const inspectResolvedCodex = Effect.fn(
  "IntegrationAuthorization.inspectResolvedCodex",
)(function* (application: IntegrationAuthorizationApplication) {
  const resolve = application.installedHarnesses.resolveCodexForAuthorization;
  if (resolve === undefined)
    return yield* Effect.fail(integrationUnavailable("Codex"));
  const resolution = yield* resolve();
  if (resolution.state !== "resolved")
    return yield* Effect.fail(integrationUnavailable("Codex"));
  const identity = yield* inspectDarwinVouchedTarget(
    resolution.executable.path,
    "codex",
  );
  if (
    identity.device !== resolution.executable.device ||
    identity.inode !== resolution.executable.inode ||
    identity.sizeBytes !== resolution.executable.sizeBytes
  ) {
    return yield* Effect.fail(integrationUnavailable("Codex"));
  }
  yield* requireSupportedCodex(application, resolution.executable.path);
  const after = yield* inspectDarwinVouchedTarget(
    resolution.executable.path,
    "codex",
  );
  if (!sameTarget(identity, after))
    return yield* Effect.fail(integrationUnavailable("Codex"));
  return identity;
});

/** Plans against the Maia-owned snapshot, never the installed `claude`. */
const inspectClaudeCodeSnapshot = Effect.fn(
  "IntegrationAuthorization.inspectClaudeCodeSnapshot",
)(function* (application: IntegrationAuthorizationApplication) {
  const source = application.claudeCode;
  if (source === undefined)
    return yield* Effect.fail(integrationUnavailable("Claude Code"));
  return yield* inspectDarwinVouchedTarget(
    yield* snapshotClaudeCodeExecutable(source),
    EXECUTOR_IDS.claudeCode,
  );
});

export const codexIntegrationApplication: VendorIntegrationApplication<"codex"> =
  Object.freeze({
    database: (database: NodeDatabaseResource) => ({
      apply: database.applyCodexIntegrationAuthorization,
      beginRevocation: database.beginCodexIntegrationRevocation,
      createPlan: database.createCodexIntegrationPlan,
      readPlan: database.readCodexIntegrationPlan,
      settleRevocation: database.settleCodexIntegrationRevocation,
      show: database.showCodexIntegrationAuthorization,
    }),
    integration: "codex",
    label: "Codex",
    policy: codexIntegrationRuntimePolicy,
    resolveTarget: inspectResolvedCodex,
    revokeTrees: (
      manager: ProcessResourceManagerService,
      authorizationRevision: string,
    ) =>
      hasCodexAuthorizationRevocation(manager)
        ? manager[processResourceManagerRevokeCodexAuthorization](
            authorizationRevision,
          )
        : revocationUnavailable(),
  });

export const claudeCodeIntegrationApplication: VendorIntegrationApplication<
  typeof EXECUTOR_IDS.claudeCode
> = Object.freeze({
  database: (database: NodeDatabaseResource) => ({
    apply: database.applyClaudeCodeIntegrationAuthorization,
    beginRevocation: database.beginClaudeCodeIntegrationRevocation,
    createPlan: database.createClaudeCodeIntegrationPlan,
    readPlan: database.readClaudeCodeIntegrationPlan,
    settleRevocation: database.settleClaudeCodeIntegrationRevocation,
    show: database.showClaudeCodeIntegrationAuthorization,
  }),
  integration: EXECUTOR_IDS.claudeCode,
  label: "Claude Code",
  policy: claudeCodeIntegrationRuntimePolicy,
  resolveTarget: inspectClaudeCodeSnapshot,
  revokeTrees: revokeIntegrationTrees(EXECUTOR_IDS.claudeCode),
});

/** The human name of a Pi RPC integration in its messages. */
const piRpcLabel = (integration: PiRpcIntegration): string =>
  vendorIntegrationDescriptor(integration).label;

/** The executable a Pi RPC integration plans against, inspected for its vouch. */
const inspectPiRpcExecutable = (integration: PiRpcIntegration) =>
  Effect.fn("IntegrationAuthorization.inspectPiRpcExecutable")(function* (
    application: IntegrationAuthorizationApplication,
  ) {
    if (application.searchPath === undefined)
      return yield* Effect.fail(
        integrationUnavailable(piRpcLabel(integration)),
      );
    return yield* inspectDarwinVouchedTarget(
      yield* resolvePiRpcExecutable(integration, application.searchPath),
      integration,
    );
  });

/** Resolves the native ACP binary on PATH, verifies provenance, and vouches its exact identity (B3). */
const inspectAcpExecutable = (entry: AcpEntry) =>
  Effect.fn("IntegrationAuthorization.inspectAcpExecutable")(function* (
    application: IntegrationAuthorizationApplication,
  ) {
    if (application.searchPath === undefined)
      return yield* Effect.fail(integrationUnavailable(entry.label));
    const resolved = yield* resolveAcpExecutable(
      entry,
      application.searchPath,
      application.acpProvenance,
    );
    const identity = yield* inspectDarwinVouchedTarget(resolved.path, entry.id);
    if (
      identity.device !== resolved.device ||
      identity.sizeBytes !== resolved.sizeBytes ||
      (resolved.inode !== undefined && identity.inode !== resolved.inode)
    ) {
      return yield* Effect.fail(integrationUnavailable(entry.label));
    }
    return identity;
  });

/**
 * An ACP entry's integration: the approved native `command`, bound to exact
 * real path, digest, owner and pinned argv policy (B3, H4).
 */
export const acpIntegrationApplication = (
  entry: AcpEntry,
): VendorIntegrationApplication<AcpEntry["id"]> =>
  Object.freeze({
    database: (database: NodeDatabaseResource) =>
      database.acpIntegrationOperations(entry.id),
    integration: entry.id,
    label: entry.label,
    policy: Object.freeze({
      adapterVersion: "acp-v1",
      ownerKinds: vendorIntegrationDescriptor(entry.id).ownerKinds,
      sandboxPolicyRevision: `h4-${entry.id}-read-v1`,
      vouchPolicyRevision: acpVouchPolicyRevision(entry),
    }),
    resolveTarget: inspectAcpExecutable(entry),
    revokeTrees: revokeIntegrationTrees(entry.id),
  });

export const piIntegrationApplication: VendorIntegrationApplication<
  typeof EXECUTOR_IDS.pi
> = Object.freeze({
  database: (database: NodeDatabaseResource) => ({
    apply: database.applyPiIntegrationAuthorization,
    beginRevocation: database.beginPiIntegrationRevocation,
    createPlan: database.createPiIntegrationPlan,
    readPlan: database.readPiIntegrationPlan,
    settleRevocation: database.settlePiIntegrationRevocation,
    show: database.showPiIntegrationAuthorization,
  }),
  integration: EXECUTOR_IDS.pi,
  label: piRpcLabel(EXECUTOR_IDS.pi),
  policy: piIntegrationRuntimePolicy,
  resolveTarget: inspectPiRpcExecutable(EXECUTOR_IDS.pi),
  revokeTrees: revokeIntegrationTrees(EXECUTOR_IDS.pi),
});

export const maiaAgentIntegrationApplication: VendorIntegrationApplication<
  typeof EXECUTOR_IDS.maiaAgent
> = Object.freeze({
  database: (database: NodeDatabaseResource) => ({
    apply: database.applyMaiaAgentIntegrationAuthorization,
    beginRevocation: database.beginMaiaAgentIntegrationRevocation,
    createPlan: database.createMaiaAgentIntegrationPlan,
    readPlan: database.readMaiaAgentIntegrationPlan,
    settleRevocation: database.settleMaiaAgentIntegrationRevocation,
    show: database.showMaiaAgentIntegrationAuthorization,
  }),
  integration: EXECUTOR_IDS.maiaAgent,
  label: piRpcLabel(EXECUTOR_IDS.maiaAgent),
  policy: maiaAgentIntegrationRuntimePolicy,
  resolveTarget: inspectPiRpcExecutable(EXECUTOR_IDS.maiaAgent),
  revokeTrees: revokeIntegrationTrees(EXECUTOR_IDS.maiaAgent),
});

const targetFromIdentity = (
  identity: DarwinVouchedTargetIdentity,
  policy: VendorRuntimePolicy,
): IntegrationPlanTarget => ({
  adapterVersion: policy.adapterVersion,
  executableIdentity: {
    device: identity.device,
    inode: identity.inode,
    sizeBytes: identity.sizeBytes,
  },
  executablePath: identity.path,
  executableSha256: identity.sha256,
  ownerKinds: policy.ownerKinds,
  sandboxPolicyRevision: policy.sandboxPolicyRevision,
  vouchPolicyRevision: policy.vouchPolicyRevision,
});

const targetPolicyIsCurrent = (
  target: IntegrationPlanRecord<VendorIntegration>["target"],
  policy: VendorRuntimePolicy,
): boolean => {
  const ownerKinds: readonly VendorOwnerKind[] = target.ownerKinds;
  return (
    target.adapterVersion === policy.adapterVersion &&
    target.sandboxPolicyRevision === policy.sandboxPolicyRevision &&
    target.vouchPolicyRevision === policy.vouchPolicyRevision &&
    ownerKinds.length === policy.ownerKinds.length &&
    policy.ownerKinds.every((ownerKind) => ownerKinds.includes(ownerKind))
  );
};

const planTargetExpectation = (
  plan: IntegrationPlanRecord<VendorIntegration>,
) => ({
  adapter: plan.integration,
  adapterVersion: plan.target.adapterVersion,
  executablePath: plan.target.executablePath,
  ownerKinds: plan.target.ownerKinds,
  sandboxPolicyRevision: plan.target.sandboxPolicyRevision,
  sha256: plan.target.executableSha256,
  vouchPolicyRevision: plan.target.vouchPolicyRevision,
});

const retainedTargetMatchesPlan = (
  lease: DarwinVouchedTargetLease,
  plan: IntegrationPlanRecord<VendorIntegration>,
): boolean =>
  lease.identity.device.toString() === plan.target.executableIdentity.device &&
  lease.identity.inode.toString() === plan.target.executableIdentity.inode &&
  lease.identity.size.toString() === plan.target.executableIdentity.sizeBytes;

export const planVendorIntegration = Effect.fn(
  "IntegrationAuthorization.planVendor",
)(function* <TIntegration extends VendorIntegration>(
  application: IntegrationAuthorizationApplication,
  vendor: VendorIntegrationApplication<TIntegration>,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<IntegrationPlanRecord<TIntegration>, NodeRuntimeError> {
  const target = targetFromIdentity(
    yield* vendor.resolveTarget(application),
    vendor.policy,
  );
  return yield* vendor.database(application.database).createPlan({
    ...input,
    planId: planIdFor(vendor.integration, {
      commandId: input.commandId,
      target,
    }),
    target,
  });
});

const readRequiredPlan = Effect.fn("IntegrationAuthorization.readRequiredPlan")(
  function* <TIntegration extends VendorIntegration>(
    application: IntegrationAuthorizationApplication,
    vendor: VendorIntegrationApplication<TIntegration>,
    planId: string,
  ) {
    const plan = yield* vendor.database(application.database).readPlan(planId);
    if (plan !== undefined) return plan;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        `The ${vendor.label} integration plan was not found.`,
      ),
    );
  },
);

export type AppliedVendorIntegration = {
  readonly authorization: AuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
  readonly recordedAt: string;
};

type ApplyVendorInput = {
  readonly commandId: string;
  readonly planId: string;
  readonly requestDigest: string;
};

type ApplyContext = {
  readonly application: IntegrationAuthorizationApplication;
  readonly input: ApplyVendorInput;
  readonly vendor: VendorIntegrationApplication<VendorIntegration>;
};

const replayVendorApply = Effect.fn("IntegrationAuthorization.replayApply")(
  function* (
    context: ApplyContext,
  ): Effect.fn.Return<AppliedVendorIntegration | undefined, NodeRuntimeError> {
    const existing = yield* context.application.database.findCommand({
      actorId: "actor_local_user",
      commandId: context.input.commandId,
      method: `integration.apply.${context.vendor.integration}`,
      requestDigest: context.input.requestDigest,
    });
    if (existing === undefined) return undefined;
    return yield* context.vendor.database(context.application.database).apply({
      ...context.input,
      policy: context.vendor.policy,
      verifyTargetIdentity: () => {
        throw makeNodeRuntimeError(
          "storage_corrupt",
          "The integration apply replay attempted a new target effect.",
        );
      },
    });
  },
);

const applyRetainedPlan = (
  context: ApplyContext,
  retained: {
    readonly lease: DarwinVouchedTargetLease;
    readonly plan: IntegrationPlanRecord<VendorIntegration>;
  },
) => {
  if (!retainedTargetMatchesPlan(retained.lease, retained.plan))
    return Effect.fail(integrationUnavailable(context.vendor.label));
  return context.vendor.database(context.application.database).apply({
    ...context.input,
    policy: context.vendor.policy,
    verifyTargetIdentity: () => {
      verifyRetainedDarwinVouchedTargetPath(retained.lease);
    },
  });
};

export const applyVendorIntegration = Effect.fn(
  "IntegrationAuthorization.applyVendor",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorIntegrationApplication<VendorIntegration>,
  input: ApplyVendorInput,
): Effect.fn.Return<AppliedVendorIntegration, NodeRuntimeError> {
  const context = { application, input, vendor };
  const replay = yield* replayVendorApply(context);
  if (replay !== undefined) return replay;
  const plan = yield* readRequiredPlan(application, vendor, input.planId);
  if (!targetPolicyIsCurrent(plan.target, vendor.policy))
    return yield* Effect.fail(policyStale(vendor.label));
  return yield* Effect.scoped(
    retainDarwinVouchedAuthorizationTarget(planTargetExpectation(plan)).pipe(
      Effect.flatMap((lease) => applyRetainedPlan(context, { lease, plan })),
    ),
  );
});

export type ShownVendorIntegration =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    };

export const showVendorIntegration = (
  application: IntegrationAuthorizationApplication,
  vendor: VendorIntegrationApplication<VendorIntegration>,
): Effect.Effect<ShownVendorIntegration, NodeRuntimeError> =>
  vendor.database(application.database).show();

const cleanAuthorizedTrees = (
  application: IntegrationAuthorizationApplication,
  vendor: VendorIntegrationApplication<VendorIntegration>,
  authorizationRevision: string,
) =>
  vendor
    .revokeTrees(application.manager, authorizationRevision)
    .pipe(Effect.result);

const settleRemoval = (
  database: VendorDatabase<VendorIntegration>,
  input: {
    readonly commandId: string;
    readonly outcome: "cleanup_unknown" | "revoked";
  },
) =>
  database.settleRevocation({
    commandId: settlementCommandIdFor(input.commandId),
    outcome: input.outcome,
    requestDigest: settlementRequestDigestFor(input.commandId, input.outcome),
  });

type RevocationStart = Effect.Success<
  ReturnType<VendorDatabase<VendorIntegration>["beginRevocation"]>
>;
type RevocationSettlement = Effect.Success<
  ReturnType<VendorDatabase<VendorIntegration>["settleRevocation"]>
>;

export type RemovedVendorIntegration = {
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
): RemovedVendorIntegration => ({
  authorization: settlement.authorization,
  delivery: revoking.delivery,
  invalidatedIssuedPermits: revoking.invalidatedIssuedPermits,
  receipt: revoking.receipt,
  recordedAt: revoking.recordedAt,
  remainingUnsettledPermits: settlement.remainingUnsettledPermits,
});

const settleCleanRemoval = Effect.fn(
  "IntegrationAuthorization.settleCleanRemoval",
)(function* (database: VendorDatabase<VendorIntegration>, commandId: string) {
  const revoked = yield* Effect.result(
    settleRemoval(database, { commandId, outcome: "revoked" }),
  );
  if (revoked._tag === "Success") return revoked.success;
  return yield* settleRemoval(database, {
    commandId,
    outcome: "cleanup_unknown",
  });
});

export const removeVendorIntegration = Effect.fn(
  "IntegrationAuthorization.removeVendor",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorIntegrationApplication<VendorIntegration>,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<RemovedVendorIntegration, NodeRuntimeError> {
  const database = vendor.database(application.database);
  const revoking = yield* database.beginRevocation(input);
  const cleanup = yield* cleanAuthorizedTrees(
    application,
    vendor,
    revoking.authorization.revision,
  );
  const clean = cleanup._tag === "Success" && cleanup.success.state === "clean";
  const settlement = clean
    ? yield* settleCleanRemoval(database, input.commandId)
    : yield* settleRemoval(database, {
        commandId: input.commandId,
        outcome: "cleanup_unknown",
      });
  return removalResult(revoking, settlement);
});
