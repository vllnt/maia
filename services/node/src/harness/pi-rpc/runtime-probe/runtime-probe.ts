import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  type PiRpcRuntimeProbeResult,
  RUNTIME_PROBE_SCHEMA_VERSION,
  runtimeProbeResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, Ref, Semaphore } from "effect";

import { piRpcIntegrationRuntimePolicy } from "../../../integration-authorization/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type PiRpcLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type { InstalledHarnessScannerService } from "../../installed/index.js";
import type {
  PiRpcAuthorizationProjection,
  PiRpcPermitTerminalReason,
} from "../authorization/index.js";
import {
  buildPiRpcLaunchPlan,
  type PiRpcArtifactIdentity,
  type PiRpcFailure,
  type PiRpcLaunchPlan,
  type ResolvedPiRpcArtifact,
  resolvePiRpcArtifact,
} from "../contract/index.js";

import { probeAuthorizedPiRpcNoModel } from "./probe.js";

export const piRpcPublicProbeProcessPolicy = Object.freeze({
  limits: {
    maximumCpuTimeMilliseconds: 5000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 7000,
  },
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
  },
} as const);

export type PiRpcRuntimeProbeService = {
  readonly probe: (
    commandId: string,
    nodePrivateRoot: string,
  ) => Effect.Effect<PiRpcRuntimeProbeResult, NodeRuntimeError>;
};

export type PiRpcRuntimeProbeApplication = {
  readonly database: NodeDatabaseResource;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly manager: ProcessResourceManagerService;
};

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const identifier = (prefix: string, seed: string): string =>
  `${prefix}_${digest(seed).slice(0, 48)}`;

const lifecycleCommand = (
  phase: "dispatch" | "issue" | "settle" | "start",
  seed: string,
): string => identifier(`pi_rpc_probe_${phase}`, seed);

const probeBase = {
  adapter: "pi-rpc",
  authority: {
    modelTurn: false,
    ownerKind: "pi-rpc-probe",
    prompt: false,
    scope: "request",
    session: false,
    tools: false,
    workspace: false,
  },
  method: "runtime.probe",
  operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
  releaseQualified: false,
  runtime: "pi",
  schemaVersion: RUNTIME_PROBE_SCHEMA_VERSION,
  transport: "stdio-jsonl",
} as const;

type WithoutProbeBase<T> = T extends unknown
  ? Omit<T, keyof typeof probeBase>
  : never;

type PiRpcProbeProjection = WithoutProbeBase<PiRpcRuntimeProbeResult>;

const projectResult = (
  input: PiRpcProbeProjection,
): Effect.Effect<PiRpcRuntimeProbeResult, NodeRuntimeError> => {
  const parsed = runtimeProbeResultSchema.safeParse({ ...probeBase, ...input });
  return parsed.success
    ? Effect.succeed(parsed.data as PiRpcRuntimeProbeResult)
    : Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The Pi RPC probe result could not be projected safely.",
        ),
      );
};

const unavailable = (
  reason: "executable_not_found" | "integration_not_authorized",
) => projectResult({ reason, status: "unavailable" });

const incompatible = (
  reason:
    | "automatic_work_disable_failed"
    | "handshake_failed"
    | "identity_mismatch"
    | "platform_unsupported"
    | "protocol_invalid"
    | "unsupported_version",
  executableVersion?: string,
) =>
  projectResult({
    ...(executableVersion === undefined ? {} : { executableVersion }),
    reason,
    status: "incompatible",
  });

const activeAuthorization = Effect.fn("PiRpcRuntimeProbe.activeAuthorization")(
  function* (
    database: NodeDatabaseResource,
  ): Effect.fn.Return<
    PiRpcAuthorizationProjection | undefined,
    NodeRuntimeError
  > {
    const shown = yield* database.showPiRpcIntegrationAuthorization();
    return shown?.authorization.state === "active"
      ? shown.authorization
      : undefined;
  },
);

type SelectedPiExecutable =
  | { readonly path: string; readonly state: "selected" }
  | { readonly state: "blocked" }
  | { readonly state: "not_found" };

const selectInstalledPiExecutable = Effect.fn(
  "PiRpcRuntimeProbe.selectInstalledPiExecutable",
)(function* (
  installedHarnesses: InstalledHarnessScannerService,
): Effect.fn.Return<SelectedPiExecutable> {
  const resolve = installedHarnesses.resolvePiForAuthorization;
  if (resolve === undefined) return { state: "not_found" };
  const executable = yield* resolve();
  if (executable.state === "not_found") return { state: "not_found" };
  if (executable.state === "blocked") return { state: "blocked" };
  return { path: executable.executable.path, state: "selected" };
});

const exactNumber = (value: bigint): number | undefined => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

const physicalIdentity = (
  identity: ResolvedPiRpcArtifact["entryPhysicalIdentity"]["realpath"]["identity"],
) => ({
  device: exactNumber(identity.device),
  inode: exactNumber(identity.inode),
  sizeBytes: exactNumber(identity.size),
});

const directoryIdentity = (
  identity: ResolvedPiRpcArtifact["packageRootPhysicalIdentity"]["realpath"]["identity"],
) => ({
  device: exactNumber(identity.device),
  inode: exactNumber(identity.inode),
});

const packageManifestSha256 = (
  artifact: ResolvedPiRpcArtifact,
): string | undefined =>
  artifact.entries.find((entry) => entry.relativePath === "package.json")
    ?.sha256;

export const projectPiRpcArtifactAuthorization = (
  artifact: ResolvedPiRpcArtifact,
) => ({
  closureSha256: artifact.closureSha256,
  entryIdentity: physicalIdentity(
    artifact.entryPhysicalIdentity.realpath.identity,
  ),
  entryPath: artifact.entryPath,
  entrySha256: artifact.entrySha256,
  excludedBinEntryCount: artifact.excludedBinEntryCount,
  fileCount: artifact.fileCount,
  interpreterArchitecture: process.arch,
  interpreterIdentity: physicalIdentity(
    artifact.interpreterPhysicalIdentity.realpath.identity,
  ),
  interpreterPath: artifact.interpreterPath,
  interpreterSha256: artifact.interpreterSha256,
  interpreterVersion: artifact.interpreterVersion,
  manifestBytes: artifact.manifestBytes,
  packageManifestSha256: packageManifestSha256(artifact),
  packageName: artifact.packageName,
  packageRootIdentity: directoryIdentity(
    artifact.packageRootPhysicalIdentity.realpath.identity,
  ),
  packageRootPath: artifact.packageRootPath,
  packageVersion: artifact.packageVersion,
  totalBytes: artifact.totalBytes,
});

export const authorizationMatchesPiRpcArtifact = (
  authorization: PiRpcAuthorizationProjection,
  artifact: ResolvedPiRpcArtifact,
): boolean =>
  authorization.adapterVersion ===
    piRpcIntegrationRuntimePolicy.adapterVersion &&
  authorization.conversationPolicyRevision ===
    piRpcIntegrationRuntimePolicy.conversationPolicyRevision &&
  authorization.vouchPolicyRevision ===
    piRpcIntegrationRuntimePolicy.vouchPolicyRevision &&
  isDeepStrictEqual(
    authorization.ownerKinds,
    piRpcIntegrationRuntimePolicy.ownerKinds,
  ) &&
  isDeepStrictEqual(
    authorization.artifact,
    projectPiRpcArtifactAuthorization(artifact),
  );

const launchArtifactFromAuthorization = (
  authorization: PiRpcAuthorizationProjection,
): PiRpcArtifactIdentity => ({
  entryPath: authorization.artifact.entryPath,
  entrySha256: authorization.artifact.entrySha256,
  interpreterPath: authorization.artifact.interpreterPath,
  interpreterSha256: authorization.artifact.interpreterSha256,
  interpreterVersion: authorization.artifact.interpreterVersion,
  packageClosureSha256: authorization.artifact.closureSha256,
  packageName: authorization.artifact.packageName,
  packageVersion: authorization.artifact.packageVersion,
});

export type PiRpcProbeIdentity = {
  readonly fenceId: string;
  readonly permitId: string;
  readonly runtimeSessionId: string;
  readonly seed: string;
};

const probeIdentity = (
  commandId: string,
  authorization: PiRpcAuthorizationProjection,
): PiRpcProbeIdentity => {
  const seed = digest({
    authorizationRevision: authorization.revision,
    closureSha256: authorization.artifact.closureSha256,
    commandId,
  });
  return {
    fenceId: identifier("fence_pi_rpc_probe", seed),
    permitId: identifier("permit_pi_rpc_probe", seed),
    runtimeSessionId: identifier("session_pi_rpc_probe", seed),
    seed,
  };
};

const permitIdentity = (authorization: PiRpcAuthorizationProjection) => ({
  authorizationRevision: authorization.revision,
  closureSha256: authorization.artifact.closureSha256,
  entrySha256: authorization.artifact.entrySha256,
  interpreterSha256: authorization.artifact.interpreterSha256,
  policy: {
    adapterVersion: authorization.adapterVersion,
    conversationPolicyRevision: authorization.conversationPolicyRevision,
    vouchPolicyRevision: authorization.vouchPolicyRevision,
  },
});

const requestDigest = (
  phase: "dispatch" | "issue" | "settle" | "start",
  value: unknown,
): string => digest({ phase, value });

export type PiRpcProbePermitLifecycle = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
  readonly settled: Ref.Ref<boolean>;
  readonly settlementLock: Semaphore.Semaphore;
};

export const makePiRpcProbePermitLifecycle = Effect.fn(
  "PiRpcRuntimeProbe.makePermitLifecycle",
)(function* (input: {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
}): Effect.fn.Return<PiRpcProbePermitLifecycle> {
  return {
    ...input,
    settled: yield* Ref.make(false),
    settlementLock: yield* Semaphore.make(1),
  };
});

export const settlePiRpcProbePermitOnce = Effect.fn(
  "PiRpcRuntimeProbe.settlePermit",
)(
  (
    lifecycle: PiRpcProbePermitLifecycle,
    reason: PiRpcPermitTerminalReason,
  ): Effect.Effect<void, NodeRuntimeError> =>
    Effect.uninterruptible(
      lifecycle.settlementLock.withPermit(
        Effect.gen(function* () {
          if (yield* Ref.get(lifecycle.settled)) return;
          yield* lifecycle.application.database.settlePiRpcIntegrationPermit({
            commandId: lifecycleCommand("settle", lifecycle.identity.seed),
            permitId: lifecycle.identity.permitId,
            reason,
            requestDigest: requestDigest("settle", {
              permitId: lifecycle.identity.permitId,
              reason,
            }),
          });
          yield* Ref.set(lifecycle.settled, true);
        }),
      ),
    ),
);

const preparedArtifactFailure = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The authorized Pi RPC artifact changed before process START.",
  );

const resolvePreparedArtifact = Effect.fn(
  "PiRpcRuntimeProbe.resolvePreparedArtifact",
)(function* (
  lifecycle: PiRpcProbePermitLifecycle,
  selectedPiExecutablePath: string,
) {
  const artifact = yield* Effect.try({
    catch: preparedArtifactFailure,
    try: () =>
      resolvePiRpcArtifact({
        interpreterPath: lifecycle.authorization.artifact.interpreterPath,
        piExecutablePath: selectedPiExecutablePath,
      }),
  });
  if (!authorizationMatchesPiRpcArtifact(lifecycle.authorization, artifact))
    return yield* Effect.fail(preparedArtifactFailure());
});

const startPermit = Effect.fn("PiRpcRuntimeProbe.startPermit")(function* (
  lifecycle: PiRpcProbePermitLifecycle,
  selectedPiExecutablePath: string,
  processTreeId: string,
) {
  yield* resolvePreparedArtifact(lifecycle, selectedPiExecutablePath);
  yield* lifecycle.application.database.startPiRpcIntegrationPermit({
    commandId: lifecycleCommand("start", lifecycle.identity.seed),
    ...permitIdentity(lifecycle.authorization),
    permitId: lifecycle.identity.permitId,
    processTreeId,
    requestDigest: requestDigest("start", {
      permitId: lifecycle.identity.permitId,
      processTreeId,
    }),
  });
});

const settleTreeReason = (
  reason: Parameters<PiRpcLaunchAuthorization["onTreeSettled"]>[0],
): PiRpcPermitTerminalReason => reason;

type LaunchAuthorizationInput = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly lifecycle: PiRpcProbePermitLifecycle;
  readonly plan: PiRpcLaunchPlan;
  readonly request: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceLaunchRequest["owner"] & {
      readonly commandId: string;
      readonly kind: "pi-rpc-probe";
      readonly sessionId: string;
    };
  };
  readonly selectedPiExecutablePath: string;
};

const launchCallbacks = (
  input: LaunchAuthorizationInput,
): Pick<
  PiRpcLaunchAuthorization,
  "onLaunchFailed" | "onPreparedToStart" | "onTreeSettled"
> => ({
  onLaunchFailed: (reason) =>
    settlePiRpcProbePermitOnce(
      input.lifecycle,
      reason === "cleanup_unknown" ? "cleanup_unknown" : "failed",
    ),
  onPreparedToStart: (processTreeId) =>
    startPermit(input.lifecycle, input.selectedPiExecutablePath, processTreeId),
  onTreeSettled: (reason) =>
    settlePiRpcProbePermitOnce(input.lifecycle, settleTreeReason(reason)),
});

const launchAuthorization = (
  input: LaunchAuthorizationInput,
): PiRpcLaunchAuthorization => ({
  ...launchCallbacks(input),
  artifact: input.plan.artifact,
  authorizationRevision: input.authorization.revision,
  fenceId: input.lifecycle.identity.fenceId,
  launchRequest: input.request,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: input.plan.sessionDirectory,
    id: input.lifecycle.identity.runtimeSessionId,
  },
  permitId: input.lifecycle.identity.permitId,
  policy: permitIdentity(input.authorization).policy,
});

const runtimeRoot = (nodePrivateRoot: string, sessionId: string): string =>
  join(nodePrivateRoot, "harness", "pi-rpc", sessionId);

const launchPlan = (
  artifact: PiRpcArtifactIdentity,
  identity: PiRpcProbeIdentity,
  nodePrivateRoot: string,
): PiRpcLaunchPlan =>
  buildPiRpcLaunchPlan({
    activation: { kind: "fresh", sessionId: identity.runtimeSessionId },
    artifact,
    nodePrivateRoot,
    workingDirectory: runtimeRoot(nodePrivateRoot, identity.runtimeSessionId),
  });

const launchRequest = (
  commandId: string,
  plan: PiRpcLaunchPlan,
): ProcessResourceLaunchRequest & {
  readonly owner: ProcessResourceLaunchRequest["owner"] & {
    readonly commandId: string;
    readonly kind: "pi-rpc-probe";
    readonly sessionId: string;
  };
} => ({
  arguments_: plan.arguments_,
  environment: plan.environment,
  executable: plan.executable,
  limits: piRpcPublicProbeProcessPolicy.limits,
  owner: {
    commandId,
    kind: "pi-rpc-probe",
    sessionId: plan.activation.sessionId,
  },
  standardInput: "pipe",
  streamLimits: piRpcPublicProbeProcessPolicy.streamLimits,
  workingDirectory: plan.workingDirectory,
});

export type PiRpcProbePermitIssueInput = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly identity: PiRpcProbeIdentity;
  readonly scopeCommandId: string;
};

const issuePermit = (input: PiRpcProbePermitIssueInput) => {
  const common = {
    ...permitIdentity(input.authorization),
    permitId: input.identity.permitId,
  };
  return input.application.database.issuePiRpcIntegrationPermit({
    ...common,
    commandId: lifecycleCommand("issue", input.identity.seed),
    fenceId: input.identity.fenceId,
    ownerKind: "pi-rpc-probe",
    requestDigest: requestDigest("issue", {
      ...common,
      fenceId: input.identity.fenceId,
      runtimeSessionId: input.identity.runtimeSessionId,
      scopeCommandId: input.scopeCommandId,
    }),
    runtimeSessionId: input.identity.runtimeSessionId,
    scopeCommandId: input.scopeCommandId,
  });
};

const dispatchPermit = (lifecycle: PiRpcProbePermitLifecycle) =>
  lifecycle.application.database.dispatchPiRpcIntegrationPermit({
    commandId: lifecycleCommand("dispatch", lifecycle.identity.seed),
    permitId: lifecycle.identity.permitId,
    requestDigest: requestDigest("dispatch", {
      permitId: lifecycle.identity.permitId,
    }),
  });

const duplicatePermitCommand = (phase: "dispatch" | "issue") =>
  makeNodeRuntimeError(
    "storage_conflict",
    `The Pi RPC probe ${phase} command was already delivered; duplicate process launch is denied.`,
    true,
  );

const issueAndDispatchAtomic = Effect.fn(
  "PiRpcRuntimeProbe.issueAndDispatchAtomic",
)(function* (
  input: PiRpcProbePermitIssueInput,
  lifecycle: PiRpcProbePermitLifecycle,
): Effect.fn.Return<PiRpcProbePermitLifecycle, NodeRuntimeError> {
  const issued = yield* issuePermit(input);
  if (issued.delivery === "duplicate")
    return yield* Effect.fail(duplicatePermitCommand("issue"));
  const dispatched = yield* Effect.result(dispatchPermit(lifecycle));
  if (dispatched._tag === "Failure") {
    yield* settlePiRpcProbePermitOnce(lifecycle, "failed");
    return yield* Effect.fail(dispatched.failure);
  }
  if (dispatched.success.delivery === "duplicate") {
    yield* settlePiRpcProbePermitOnce(lifecycle, "failed");
    return yield* Effect.fail(duplicatePermitCommand("dispatch"));
  }
  return lifecycle;
});

export const issueAndDispatchPiRpcProbePermit = Effect.fn(
  "PiRpcRuntimeProbe.issueAndDispatch",
)(function* (
  input: PiRpcProbePermitIssueInput,
): Effect.fn.Return<PiRpcProbePermitLifecycle, NodeRuntimeError> {
  const lifecycle = yield* makePiRpcProbePermitLifecycle({
    application: input.application,
    authorization: input.authorization,
    identity: input.identity,
  });
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const dispatched = yield* issueAndDispatchAtomic(input, lifecycle);
      yield* restore(Effect.yieldNow);
      return dispatched;
    }),
  ).pipe(
    Effect.onInterrupt(() => settlePiRpcProbePermitOnce(lifecycle, "failed")),
  );
});

const piFailureReason = (
  failure: PiRpcFailure,
):
  | "automatic_work_disable_failed"
  | "handshake_failed"
  | "identity_mismatch"
  | "protocol_invalid" => {
  if (failure.reason === "command_rejected")
    return "automatic_work_disable_failed";
  if (failure.reason === "invalid_request") return "identity_mismatch";
  if (
    failure.reason === "input_limit_exceeded" ||
    failure.reason === "output_limit_exceeded" ||
    failure.reason === "protocol_invalid"
  )
    return "protocol_invalid";
  return "handshake_failed";
};

type AuthorizedProbeInput = {
  readonly application: PiRpcRuntimeProbeApplication;
  readonly authorization: PiRpcAuthorizationProjection;
  readonly commandId: string;
  readonly nodePrivateRoot: string;
  readonly selectedPiExecutablePath: string;
};

const prepareAuthorizedProbe = Effect.fn("PiRpcRuntimeProbe.prepare")(
  function* (input: AuthorizedProbeInput) {
    const identity = probeIdentity(input.commandId, input.authorization);
    const plan = launchPlan(
      launchArtifactFromAuthorization(input.authorization),
      identity,
      input.nodePrivateRoot,
    );
    const lifecycle = yield* issueAndDispatchPiRpcProbePermit({
      application: input.application,
      authorization: input.authorization,
      identity,
      scopeCommandId: input.commandId,
    });
    return {
      authorization: launchAuthorization({
        authorization: input.authorization,
        lifecycle,
        plan,
        request: launchRequest(input.commandId, plan),
        selectedPiExecutablePath: input.selectedPiExecutablePath,
      }),
      lifecycle,
      plan,
    };
  },
);

const executePreparedProbe = Effect.fn("PiRpcRuntimeProbe.executePrepared")(
  function* (
    input: AuthorizedProbeInput,
    prepared: Effect.Success<ReturnType<typeof prepareAuthorizedProbe>>,
  ) {
    const startedAt = yield* Clock.monotonicTimeNanos;
    const outcome = yield* Effect.result(
      probeAuthorizedPiRpcNoModel({
        authorization: prepared.authorization,
        launchPlan: prepared.plan,
        manager: input.application.manager,
      }),
    );
    return { outcome, startedAt };
  },
);

const projectAuthorizedProbeOutcome = Effect.fn(
  "PiRpcRuntimeProbe.projectOutcome",
)(function* (
  input: AuthorizedProbeInput,
  prepared: Effect.Success<ReturnType<typeof prepareAuthorizedProbe>>,
  execution: Effect.Success<ReturnType<typeof executePreparedProbe>>,
) {
  if (execution.outcome._tag === "Failure") {
    const failure = execution.outcome.failure;
    yield* settlePiRpcProbePermitOnce(
      prepared.lifecycle,
      failure.reason === "cleanup_unknown" ? "cleanup_unknown" : "failed",
    );
    return yield* incompatible(
      piFailureReason(failure),
      input.authorization.artifact.packageVersion,
    );
  }
  yield* settlePiRpcProbePermitOnce(prepared.lifecycle, "completed");
  const endedAt = yield* Clock.monotonicTimeNanos;
  return yield* projectResult({
    automaticCompactionEnabled: false,
    automaticRetryEnabled: false,
    executableVersion: input.authorization.artifact.packageVersion,
    handshakeMilliseconds: Math.min(
      5000,
      Math.ceil(Number(endedAt - execution.startedAt) / 1_000_000),
    ),
    platform: { family: "unix", os: "macos" },
    status: "ready",
  });
});

const runAuthorizedProbe = Effect.fn("PiRpcRuntimeProbe.runAuthorized")(
  function* (
    input: AuthorizedProbeInput,
  ): Effect.fn.Return<PiRpcRuntimeProbeResult, NodeRuntimeError> {
    const prepared = yield* prepareAuthorizedProbe(input);
    return yield* Effect.gen(function* () {
      const execution = yield* executePreparedProbe(input, prepared);
      return yield* projectAuthorizedProbeOutcome(input, prepared, execution);
    }).pipe(
      Effect.onInterrupt(() =>
        settlePiRpcProbePermitOnce(prepared.lifecycle, "failed"),
      ),
    );
  },
);

export const probePiRpcRuntime = Effect.fn("PiRpcRuntimeProbe.probe")(
  function* (
    application: PiRpcRuntimeProbeApplication,
    input: { readonly commandId: string; readonly nodePrivateRoot: string },
  ): Effect.fn.Return<PiRpcRuntimeProbeResult, NodeRuntimeError> {
    if (process.platform !== "darwin")
      return yield* incompatible("platform_unsupported");
    const authorization = yield* activeAuthorization(application.database);
    if (authorization === undefined)
      return yield* unavailable("integration_not_authorized");
    const selected = yield* selectInstalledPiExecutable(
      application.installedHarnesses,
    );
    if (selected.state === "not_found")
      return yield* unavailable("executable_not_found");
    if (selected.state === "blocked")
      return yield* incompatible(
        "identity_mismatch",
        authorization.artifact.packageVersion,
      );
    return yield* runAuthorizedProbe({
      application,
      authorization,
      commandId: input.commandId,
      nodePrivateRoot: input.nodePrivateRoot,
      selectedPiExecutablePath: selected.path,
    });
  },
);

export const makePiRpcRuntimeProbeService = (
  application: PiRpcRuntimeProbeApplication,
): PiRpcRuntimeProbeService => ({
  probe: (commandId, nodePrivateRoot) =>
    probePiRpcRuntime(application, { commandId, nodePrivateRoot }),
});
