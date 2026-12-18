import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Effect } from "effect";

import type {
  PiRpcIntegrationPlanRecord,
  PiRpcIntegrationPlanTarget,
} from "../harness/pi-rpc/authorization/index.js";
import {
  PI_RPC_SESSION_PACKAGE_VERSION,
  type ResolvedPiRpcArtifact,
  resolvePiRpcArtifact,
} from "../harness/pi-rpc/contract/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  hasPiRpcAuthorizationRevocation,
  processResourceManagerRevokePiRpcAuthorization,
} from "../runtime/process/resource/contract/index.js";

import {
  type IntegrationAuthorizationApplication,
  withPlanAndStatusAdmission,
} from "./application.js";

export const piRpcIntegrationRuntimePolicy = Object.freeze({
  adapterVersion: "pi-rpc-v1",
  conversationPolicyRevision: "adr-009-pi-rpc-conversation-v2",
  ownerKinds: ["pi-rpc-probe", "pi-rpc-session"] as const,
  vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
});

const unavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The closed-catalog Pi RPC integration target is unavailable.",
  );

export const requirePiRpcIntegrationPlatform = (): Effect.Effect<
  void,
  NodeRuntimeError
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Pi RPC integration authorization is unsupported on this platform.",
        ),
      );

const exactNumber = (value: bigint, label: string): number => {
  const number = Number(value);
  if (Number.isSafeInteger(number) && number >= 0) return number;
  throw makeNodeRuntimeError(
    "internal_error",
    `The ${label} filesystem identity exceeds the supported range.`,
  );
};

const packageManifestSha256 = (artifact: ResolvedPiRpcArtifact): string => {
  const entry = artifact.entries.find(
    (candidate) => candidate.relativePath === "package.json",
  );
  if (entry !== undefined) return entry.sha256;
  throw unavailable();
};

const fileIdentity = (
  identity: ResolvedPiRpcArtifact["entryPhysicalIdentity"]["realpath"]["identity"],
  label: string,
) => ({
  device: exactNumber(identity.device, `${label} device`),
  inode: exactNumber(identity.inode, `${label} inode`),
  sizeBytes: exactNumber(identity.size, `${label} size`),
});

const directoryIdentity = (
  identity: ResolvedPiRpcArtifact["packageRootPhysicalIdentity"]["realpath"]["identity"],
  label: string,
) => ({
  device: exactNumber(identity.device, `${label} device`),
  inode: exactNumber(identity.inode, `${label} inode`),
});

const packageIdentity = (artifact: ResolvedPiRpcArtifact) => ({
  packageManifestSha256: packageManifestSha256(artifact),
  packageName: artifact.packageName,
  packageRootIdentity: directoryIdentity(
    artifact.packageRootPhysicalIdentity.realpath.identity,
    "Pi RPC package-root",
  ),
  packageRootPath: artifact.packageRootPath,
  packageVersion: artifact.packageVersion,
});

const artifactFromResolved = (
  artifact: ResolvedPiRpcArtifact,
): PiRpcIntegrationPlanTarget["artifact"] => ({
  closureSha256: artifact.closureSha256,
  entries: artifact.entries,
  entryIdentity: fileIdentity(
    artifact.entryPhysicalIdentity.realpath.identity,
    "Pi RPC entry",
  ),
  entryPath: artifact.entryPath,
  entrySha256: artifact.entrySha256,
  excludedBinEntryCount: artifact.excludedBinEntryCount,
  fileCount: artifact.fileCount,
  interpreterArchitecture: process.arch === "arm64" ? "arm64" : "x64",
  interpreterIdentity: fileIdentity(
    artifact.interpreterPhysicalIdentity.realpath.identity,
    "Pi RPC interpreter",
  ),
  interpreterPath: artifact.interpreterPath,
  interpreterSha256: artifact.interpreterSha256,
  interpreterVersion: "24.24.0",
  manifestBytes: artifact.manifestBytes,
  ...packageIdentity(artifact),
  totalBytes: artifact.totalBytes,
});

const targetFromResolved = (
  artifact: ResolvedPiRpcArtifact,
): PiRpcIntegrationPlanTarget => {
  if (artifact.packageVersion !== PI_RPC_SESSION_PACKAGE_VERSION) {
    throw unavailable();
  }
  return {
    adapterVersion: piRpcIntegrationRuntimePolicy.adapterVersion,
    artifact: artifactFromResolved(artifact),
    conversationPolicyRevision:
      piRpcIntegrationRuntimePolicy.conversationPolicyRevision,
    ownerKinds: piRpcIntegrationRuntimePolicy.ownerKinds,
    vouchPolicyRevision: piRpcIntegrationRuntimePolicy.vouchPolicyRevision,
  };
};

const resolvePiRpcExecutable = Effect.fn(
  "IntegrationAuthorization.resolvePiRpcExecutable",
)(function* (application: IntegrationAuthorizationApplication) {
  const resolve = application.installedHarnesses.resolvePiForAuthorization;
  if (resolve === undefined) return yield* Effect.fail(unavailable());
  const resolved = yield* resolve();
  if (resolved.state !== "resolved") return yield* Effect.fail(unavailable());
  return resolved.executable.path;
});

const resolvePiRpcTarget = Effect.fn(
  "IntegrationAuthorization.resolvePiRpcTarget",
)(function* (application: IntegrationAuthorizationApplication) {
  const executablePath = yield* resolvePiRpcExecutable(application);
  return yield* Effect.try({
    catch: () => unavailable(),
    try: () =>
      resolvePiRpcArtifact({
        interpreterPath: process.execPath,
        piExecutablePath: executablePath,
      }),
  });
});

const planIdFor = (
  commandId: string,
  target: PiRpcIntegrationPlanTarget,
): string =>
  `plan_pi_rpc_${createHash("sha256")
    .update(
      JSON.stringify({
        closureSha256: target.artifact.closureSha256,
        commandId,
        entrySha256: target.artifact.entrySha256,
        interpreterSha256: target.artifact.interpreterSha256,
        policy: piRpcIntegrationRuntimePolicy,
      }),
    )
    .digest("hex")
    .slice(0, 48)}`;

export const planPiRpcIntegration = Effect.fn(
  "IntegrationAuthorization.planPiRpc",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<PiRpcIntegrationPlanRecord, NodeRuntimeError> {
  const target = targetFromResolved(yield* resolvePiRpcTarget(application));
  return yield* application.database.createPiRpcIntegrationPlan({
    ...input,
    planId: planIdFor(input.commandId, target),
    target,
  });
});

const readRequiredPlan = Effect.fn(
  "IntegrationAuthorization.readRequiredPiRpcPlan",
)(function* (application: IntegrationAuthorizationApplication, planId: string) {
  const plan = yield* application.database.readPiRpcIntegrationPlan(planId);
  if (plan !== undefined) return plan;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "resource_not_found",
      "The Pi RPC integration plan was not found.",
    ),
  );
});

/**
 * The Node.js version a plan answers with. A command an earlier release
 * planned replays the plan it stored, which names the Node.js that release
 * ran on, so the Node refuses that plan rather than relabel it.
 * @param plan - the plan the command created or replayed
 * @returns the current pin, or a storage conflict for an older plan
 */
export const currentPiRpcPlanInterpreterVersion = (
  plan: PiRpcIntegrationPlanRecord,
): Effect.Effect<"24.24.0", NodeRuntimeError> => {
  const version = plan.target.artifact.interpreterVersion;
  return version === "24.24.0"
    ? Effect.succeed(version)
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The replayed Pi RPC integration plan names another Node.js version; plan again with a new command.",
        ),
      );
};

export const piRpcIntegrationPlanMatchesCurrentTarget = (
  plan: PiRpcIntegrationPlanRecord,
  target: PiRpcIntegrationPlanTarget,
): boolean => {
  const { entries: _entries, ...artifact } = target.artifact;
  return isDeepStrictEqual(plan.target, {
    adapter: "pi-rpc",
    adapterVersion: target.adapterVersion,
    artifact,
    conversationPolicyRevision: target.conversationPolicyRevision,
    ownerKinds: target.ownerKinds,
    vouchPolicyRevision: target.vouchPolicyRevision,
  });
};

type ApplyInput = {
  readonly commandId: string;
  readonly planId: string;
  readonly requestDigest: string;
};

const replayApply = Effect.fn("IntegrationAuthorization.replayPiRpcApply")(
  function* (
    application: IntegrationAuthorizationApplication,
    input: ApplyInput,
  ) {
    const existing = yield* application.database.findCommand({
      actorId: "actor_local_user",
      commandId: input.commandId,
      method: "integration.apply.pi-rpc",
      requestDigest: input.requestDigest,
    });
    if (existing === undefined) return;
    return yield* application.database.applyPiRpcIntegrationAuthorization({
      ...input,
      policy: piRpcIntegrationRuntimePolicy,
      verifyArtifactIdentity: () => {
        throw makeNodeRuntimeError(
          "storage_corrupt",
          "The Pi RPC apply replay attempted a new artifact effect.",
        );
      },
    });
  },
);

const verifyCurrentPlanTarget =
  (plan: PiRpcIntegrationPlanRecord, executablePath: string): (() => void) =>
  () => {
    try {
      const artifact = resolvePiRpcArtifact({
        interpreterPath: process.execPath,
        piExecutablePath: executablePath,
      });
      if (
        !piRpcIntegrationPlanMatchesCurrentTarget(
          plan,
          targetFromResolved(artifact),
        )
      )
        throw unavailable();
    } catch {
      throw unavailable();
    }
  };

export const applyPiRpcIntegration = Effect.fn(
  "IntegrationAuthorization.applyPiRpc",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: ApplyInput,
) {
  const replay = yield* replayApply(application, input);
  if (replay !== undefined) return replay;
  const plan = yield* readRequiredPlan(application, input.planId);
  const executablePath = yield* resolvePiRpcExecutable(application);
  return yield* application.database.applyPiRpcIntegrationAuthorization({
    ...input,
    policy: piRpcIntegrationRuntimePolicy,
    verifyArtifactIdentity: verifyCurrentPlanTarget(plan, executablePath),
  });
});

export const showPiRpcIntegration = (
  application: IntegrationAuthorizationApplication,
) => application.database.showPiRpcIntegrationAuthorization();

const settlementIdentity = (
  commandId: string,
  outcome: "cleanup_unknown" | "revoked",
) => ({
  commandId: `ia.pi.remove.settle.${createHash("sha256")
    .update(commandId)
    .digest("hex")
    .slice(0, 48)}`,
  requestDigest: createHash("sha256")
    .update(JSON.stringify({ commandId, outcome }))
    .digest("hex"),
});

export const removePiRpcIntegration = Effect.fn(
  "IntegrationAuthorization.removePiRpc",
)(function* (
  application: IntegrationAuthorizationApplication,
  input: { readonly commandId: string; readonly requestDigest: string },
) {
  const revoking =
    yield* application.database.beginPiRpcIntegrationRevocation(input);
  const cleanup = hasPiRpcAuthorizationRevocation(application.manager)
    ? yield* application.manager[
        processResourceManagerRevokePiRpcAuthorization
      ](revoking.authorization.revision).pipe(Effect.result)
    : ({ _tag: "Failure" } as const);
  const outcome =
    cleanup._tag === "Success" && cleanup.success.state === "clean"
      ? ("revoked" as const)
      : ("cleanup_unknown" as const);
  const settlement =
    yield* application.database.settlePiRpcIntegrationRevocation({
      ...settlementIdentity(input.commandId, outcome),
      outcome,
    });
  return {
    ...revoking,
    authorization: settlement.authorization,
    remainingUnsettledPermits: settlement.remainingUnsettledPermits,
  };
});

export const withPiRpcPlanAdmission = <TValue>(
  application: IntegrationAuthorizationApplication,
  operation: Effect.Effect<TValue, NodeRuntimeError>,
) => withPlanAndStatusAdmission(application, operation);
