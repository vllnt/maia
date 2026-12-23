import { randomBytes, randomUUID } from "node:crypto";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import {
  Clock,
  Context,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Ref,
  type Result,
  type Scope,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  type ManagedAdoptedTerminalProcess,
  type ManagedProcess,
  type ManagedProcessExit,
  type ManagedTerminalAdoption,
  type ManagedTerminalControl,
  type ManagedTerminalLease,
  normalizeProcessLaunch,
  type ProcessCleanupOutcome,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerAdopt,
  processResourceManagerAdopt,
  processResourceManagerAuthorizedSpawn,
  processResourceManagerRevokeCodexAuthorization,
  type ProcessResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokeIntegrationAuthorization,
  processResourceManagerRevokePiRpcAuthorization,
  type ProcessResourceManagerService,
  processResourceManagerVerifyInvocationAttachmentOwner,
  processResourcePolicy,
  type ProcessTerminationReason,
  type RegisteredProcessResourceLaunchRequest,
  settlementReason,
  type SkillsLaunchAuthorization,
  type VendorLaunchAuthorization,
} from "../contract/index.js";
import type { VendorIntegration } from "../integration-authorization/index.js";
import {
  invocationAttachmentProcessOwnerId,
  managedPiAuthorizationForRequest,
  piRpcAuthorizationForRequest,
  requireInvocationAttachmentLaunchAuthorization,
  suppliedVendorLaunchAuthorizations,
  vendorIntegrationForOwner,
  vendorLaunchAuthorization,
  verifyProcessLaunchAuthority,
  verifyResolvedManagedPiWorkerArtifact,
  verifySkillsPackage,
} from "../launch/index.js";
import {
  hardContainmentTarget,
  nativeHostPlatformForTarget,
} from "../native-host/artifact/index.js";
import {
  CgroupDelegation,
  type CgroupDelegationState,
  HelperPlacement,
  type HelperPlacementRefusal,
  type HelperPlacementState,
  LandlockAbi,
  type LandlockScopedState,
  nativeHostCapability,
  nativeHostTargetSource,
  type NativeManagedLifecycle,
  type NativeProcessHostAdapterService,
  type NativeProcessHostPrepared,
  type NativeProcessHostProcess,
  projectNativeHostSamplingDiagnostics,
  projectNativeHostSnapshot,
} from "../native-host/index.js";
import {
  isLinuxProcessHostTarget,
  PROCESS_HOST_LEASE_TOKEN_BYTES,
  type ProcessHostLease,
  type ProcessHostTargetTriple,
  validProcessHostCapabilityForTier,
} from "../native-host/protocol/index.js";
import { recordActiveTrees, recordProcessOutcome } from "../tree/index.js";

import {
  hardContainmentProcessResourceCapability,
  macosCooperativeProcessResourceCapability,
  projectProcessResourceManagerHealth,
  projectProcessResourceObservations,
} from "./health.js";
import { skillsAuthorizationForRequest } from "./skills-authority.js";

/**
 * Forces a Terminal on a Linux helper to launch under a lease: the helper keeps
 * its tree when this Node goes away, and a later Node takes it back through
 * `processResourceManagerAdopt`. Off by default, and the product composition
 * leaves it off: there a Terminal launches under a lease when its helper can
 * live in the helper unit (`HelperPlacement`) and not otherwise, because a
 * helper left in the Node unit's cgroup ends with the Node. A test turns it on
 * to see the lease.
 */
export class KeepTerminals extends Context.Reference<boolean>(
  "@maiaos/node/runtime/process/resource/KeepTerminals",
  { defaultValue: () => false },
) {}

type PermitDisposition = "fenced" | "held" | "released";

type NativeEntryLifecycle = NativeManagedLifecycle & {
  readonly settled: boolean;
  readonly terminationReason?: ProcessTerminationReason;
};

type NativeManagerEntry = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly capabilityBitmap: bigint;
  /** Set once the Terminal's holder left the tree to its helper: it outlives this manager. */
  kept?: true;
  readonly lifecycle: Ref.Ref<NativeEntryLifecycle>;
  readonly permit: Ref.Ref<PermitDisposition>;
  process?: NativeProcessHostProcess;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly treeId: string;
  watcher?: Fiber.Fiber<unknown, unknown>;
};

type NativeManagerState = {
  readonly accounting: Ref.Ref<NativeManagerAccounting>;
  readonly adapter: NativeProcessHostAdapterService;
  readonly attachmentOwners: Map<string, string>;
  /** The Linux launch prerequisite; other targets never read it. */
  readonly cgroupDelegation: Effect.Effect<CgroupDelegationState>;
  readonly entries: Map<string, NativeManagerEntry>;
  readonly fibers: FiberSet.FiberSet;
  /** Whether a Terminal launches under a lease even where its helper cannot live in the helper unit. */
  readonly keepTerminals: boolean;
  /** The Linux launch prerequisite on the kernel; other targets never read it. */
  readonly landlockScoped: Effect.Effect<LandlockScopedState>;
  /** Where a Terminal's helper can live to outlive the Node; read at each Terminal launch. */
  readonly placement: Effect.Effect<HelperPlacementState>;
  readonly targetTriple: ProcessHostTargetTriple;
};

type NativeManagerAccounting = {
  readonly activeTrees: number;
  readonly admissionUsedTrees: number;
  readonly cleanupUnknownTrees: number;
  readonly fencedTrees: number;
  readonly trackedTreeIds: ReadonlySet<string>;
  readonly watcherTreeIds: ReadonlySet<string>;
};

type NativeManagerService = ProcessResourceManagerService & {
  readonly [processResourceManagerAdopt]: ProcessResourceManagerAdopt;
  readonly [processResourceManagerAuthorizedSpawn]: (
    request: ProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) => Effect.Effect<ManagedProcess, NodeRuntimeError, Scope.Scope>;
  readonly [processResourceManagerRevokeCodexAuthorization]: (
    authorizationRevision: string,
  ) => Effect.Effect<
    {
      readonly matchedTrees: number;
      readonly state: "clean" | "cleanup_unknown";
    },
    NodeRuntimeError
  >;
  readonly [processResourceManagerRevokeIntegrationAuthorization]: ProcessResourceManagerRevokeIntegrationAuthorization;
  readonly [processResourceManagerRevokePiRpcAuthorization]: (
    authorizationRevision: string,
  ) => Effect.Effect<
    {
      readonly matchedTrees: number;
      readonly state: "clean" | "cleanup_unknown";
    },
    NodeRuntimeError
  >;
  readonly [processResourceManagerVerifyInvocationAttachmentOwner]: (
    processOwnerId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type NativeManagerRuntimeIdentity = {
  readonly architecture: string;
  readonly platform: NodeJS.Platform;
};

const managerError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

const codexDenied = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is not source-enabled.",
  );

const requireAdmission = Effect.fn("ProcessResourceManager.nativeAdmit")(
  function* (
    state: NativeManagerState,
  ): Effect.fn.Return<Ref.Ref<PermitDisposition>, NodeRuntimeError> {
    const admitted = yield* Ref.modify(state.accounting, (current) => {
      if (
        current.admissionUsedTrees >= processResourcePolicy.maximumActiveTrees
      ) {
        return [false, current] as const;
      }
      return [
        true,
        {
          ...current,
          admissionUsedTrees: current.admissionUsedTrees + 1,
        },
      ] as const;
    });
    if (!admitted) {
      return yield* Effect.fail(
        managerError("The managed process capacity is exhausted."),
      );
    }
    return yield* Ref.make<PermitDisposition>("held");
  },
);

const releasePermitEffect = Effect.fn("ProcessResourceManager.nativeRelease")(
  function* (state: NativeManagerState, permit: Ref.Ref<PermitDisposition>) {
    const release = yield* Ref.modify(permit, (current) => [
      current === "held",
      current === "held" ? "released" : current,
    ]);
    if (release) {
      yield* Ref.update(state.accounting, (current) => ({
        ...current,
        admissionUsedTrees: current.admissionUsedTrees - 1,
      }));
    }
  },
);

const releasePermit = (
  state: NativeManagerState,
  permit: Ref.Ref<PermitDisposition>,
) => releasePermitEffect(state, permit).pipe(Effect.uninterruptible);

const initialLifecycle = (): NativeEntryLifecycle => ({
  cleanup: { state: "active" },
  exit: { state: "running" },
  settled: false,
});

const isQualifiedRuntime = (
  targetTriple: ProcessHostTargetTriple,
  runtimeIdentity: NativeManagerRuntimeIdentity,
): boolean =>
  nativeHostPlatformForTarget(targetTriple, runtimeIdentity) !== undefined;

/** The macOS compatibility tier of each owner; hard platforms override it. */
const cooperativeTierFor = (
  request: ProcessResourceLaunchRequest,
): RegisteredProcessResourceLaunchRequest["selectedTier"] => {
  switch (request.owner.kind) {
    case "execution-command":
    case "git-inspection":
    case "secret-store":
    case "skills-listing":
      return "vouched_runtime";
    case "interactive-terminal":
      return "local_user_interactive_terminal";
    case "pi-rpc-probe":
    case "pi-rpc-session":
      return "cooperative_pi_rpc_conversation";
    case "antigravity-session":
    case "claude-code-login":
    case "claude-code-session":
    case "codex-probe":
    case "codex-session":
    case "grok-cli-session":
    case "maia-agent-session":
    case "pi-session":
      return "cooperative_multi_pgid";
    case "pi-managed-session":
      return "hard_containment";
  }
};

/**
 * A hard platform contains every owner, except a person's Terminal on Linux:
 * it runs with the person's own authority, like macOS's (D-175), in its own
 * tree that the host still kills and checks empty.
 */
const selectedTierFor = (
  request: ProcessResourceLaunchRequest,
  targetTriple: ProcessHostTargetTriple,
): RegisteredProcessResourceLaunchRequest["selectedTier"] => {
  if (!hardContainmentTarget(targetTriple)) return cooperativeTierFor(request);
  return isLinuxProcessHostTarget(targetTriple) &&
    request.owner.kind === "interactive-terminal"
    ? "local_user_interactive_terminal"
    : "hard_containment";
};

const validVendorAuthorization = (
  vendor: VendorLaunchAuthorization,
  input: {
    readonly integration: VendorIntegration;
    readonly request: ProcessResourceLaunchRequest;
  },
): boolean =>
  vendor.vouchTarget.adapter === input.integration &&
  vendor.vouchTarget.executablePath === input.request.executable &&
  vendor.vouchTarget.ownerKinds.includes(input.request.owner.kind) &&
  vendor.policy.adapterVersion === vendor.vouchTarget.adapterVersion &&
  vendor.policy.sandboxPolicyRevision ===
    vendor.vouchTarget.sandboxPolicyRevision &&
  vendor.policy.vouchPolicyRevision === vendor.vouchTarget.vouchPolicyRevision;

/** Accepts the owner's own vendor authorization when it binds this exact launch. */
const vendorAuthorizationForRequest = (
  integration: VendorIntegration,
  request: ProcessResourceLaunchRequest,
  launchAuthorization?: ProcessLaunchAuthorization,
): undefined | VendorLaunchAuthorization => {
  if (vendorIntegrationForOwner(request.owner.kind) !== integration) return;
  const vendor = vendorLaunchAuthorization(launchAuthorization, integration);
  return vendor !== undefined &&
    validVendorAuthorization(vendor, { integration, request })
    ? vendor
    : undefined;
};

type SelectRegisteredLaunchInput = {
  readonly launchAuthorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtimeIdentity: NativeManagerRuntimeIdentity;
  readonly targetTriple: ProcessHostTargetTriple;
};

type SelectedLaunch =
  | {
      readonly authorization?: ProcessLaunchAuthorization;
      readonly request: RegisteredProcessResourceLaunchRequest;
      readonly state: "valid";
    }
  | { readonly error: NodeRuntimeError; readonly state: "invalid" };

const invalidLaunch = (error: NodeRuntimeError): SelectedLaunch => ({
  error,
  state: "invalid",
});

type SelectedAuthorizationInput = Pick<
  ProcessLaunchAuthorization,
  | "claudeCode"
  | "codex"
  | "grokCli"
  | "invocationAttachment"
  | "maiaAgent"
  | "managedPi"
  | "piRpc"
  | "skills"
  | typeof EXECUTOR_IDS.antigravity
  | typeof EXECUTOR_IDS.pi
>;

/** The authorizations a launch carries; its one caller names every key. */
const selectedAuthorization = (
  input: SelectedAuthorizationInput,
): ProcessLaunchAuthorization | undefined => {
  if (Object.values(input).every((value) => value === undefined))
    return undefined;
  const {
    antigravity,
    claudeCode,
    codex,
    grokCli,
    invocationAttachment,
    maiaAgent,
    managedPi,
    pi,
    piRpc,
    skills,
  } = input;
  return Object.freeze({
    ...(antigravity === undefined ? {} : { antigravity }),
    ...(claudeCode === undefined ? {} : { claudeCode }),
    ...(codex === undefined ? {} : { codex }),
    ...(grokCli === undefined ? {} : { grokCli }),
    ...(invocationAttachment === undefined ? {} : { invocationAttachment }),
    ...(maiaAgent === undefined ? {} : { maiaAgent }),
    ...(managedPi === undefined ? {} : { managedPi }),
    ...(pi === undefined ? {} : { pi }),
    ...(piRpc === undefined ? {} : { piRpc }),
    ...(skills === undefined ? {} : { skills }),
  });
};

type AuthorizationSelection =
  | { readonly authorization?: ProcessLaunchAuthorization; state: "valid" }
  | { readonly error?: NodeRuntimeError; readonly state: "invalid" };

const attachmentDenied = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Invocation attachment launch authorization is invalid.",
  );

const inheritedHandleUnsupported = (): NodeRuntimeError =>
  managerError(
    "The inherited Invocation attachment handle is unsupported on this native process host.",
  );

const selectInvocationAttachment = (
  request: ProcessResourceLaunchRequest,
  targetTriple: ProcessHostTargetTriple,
  launchAuthorization?: ProcessLaunchAuthorization,
): AuthorizationSelection => {
  const invocationAttachment = launchAuthorization?.invocationAttachment;
  if (invocationAttachment === undefined) return { state: "valid" };
  if (targetTriple !== "darwin-arm64") {
    return { error: inheritedHandleUnsupported(), state: "invalid" };
  }
  if (
    invocationAttachment.processOwnerId !==
    invocationAttachmentProcessOwnerId(request.owner)
  ) {
    return { error: attachmentDenied(), state: "invalid" };
  }
  return {
    authorization: { invocationAttachment },
    state: "valid",
  };
};

type LifecycleAuthorizationSelection = {
  readonly antigravity: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly claudeCode: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly codex: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly grokCli: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly launchAuthorization?: ProcessLaunchAuthorization;
  readonly maiaAgent: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly managedPi: ReturnType<typeof managedPiAuthorizationForRequest>;
  readonly pi: ReturnType<typeof vendorAuthorizationForRequest>;
  readonly piRpc: ReturnType<typeof piRpcAuthorizationForRequest>;
  readonly request: ProcessResourceLaunchRequest;
  readonly skills: ReturnType<typeof skillsAuthorizationForRequest>;
};

const rejectedSupplied = (supplied: unknown, selected: unknown): boolean =>
  supplied !== undefined && selected === undefined;

/** Claude Code, maia-agent, pi and the ACP agents have no public spawn path: each launches under its authorization. */
const requiredAuthorizationMissing = (
  input: LifecycleAuthorizationSelection,
): boolean => {
  const kind = input.request.owner.kind;
  if (kind === "antigravity-session") return input.antigravity === undefined;
  if (kind === "claude-code-login" || kind === "claude-code-session")
    return input.claudeCode === undefined;
  if (kind === "grok-cli-session") return input.grokCli === undefined;
  if (kind === "maia-agent-session") return input.maiaAgent === undefined;
  if (kind === "pi-session") return input.pi === undefined;
  if (kind === "pi-managed-session") return input.managedPi === undefined;
  if (kind === "skills-listing") return input.skills === undefined;
  if (kind === "pi-rpc-probe" || kind === "pi-rpc-session") {
    return input.piRpc === undefined;
  }
  return false;
};

const invalidLifecycleAuthorization = (
  input: LifecycleAuthorizationSelection,
): boolean => {
  const launch = input.launchAuthorization;
  const supplied = [
    launch?.antigravity,
    launch?.claudeCode,
    launch?.codex,
    launch?.grokCli,
    launch?.maiaAgent,
    launch?.managedPi,
    launch?.pi,
    launch?.piRpc,
    launch?.skills,
  ].filter((value) => value !== undefined).length;
  return (
    supplied > 1 ||
    rejectedSupplied(launch?.antigravity, input.antigravity) ||
    rejectedSupplied(launch?.claudeCode, input.claudeCode) ||
    rejectedSupplied(launch?.codex, input.codex) ||
    rejectedSupplied(launch?.grokCli, input.grokCli) ||
    rejectedSupplied(launch?.maiaAgent, input.maiaAgent) ||
    rejectedSupplied(launch?.managedPi, input.managedPi) ||
    rejectedSupplied(launch?.pi, input.pi) ||
    rejectedSupplied(launch?.piRpc, input.piRpc) ||
    rejectedSupplied(launch?.skills, input.skills) ||
    requiredAuthorizationMissing(input)
  );
};

const lifecycleSelection = (
  request: ProcessResourceLaunchRequest,
  launchAuthorization?: ProcessLaunchAuthorization,
): LifecycleAuthorizationSelection => {
  const vendor = (integration: VendorIntegration) =>
    vendorAuthorizationForRequest(integration, request, launchAuthorization);
  return {
    antigravity: vendor(EXECUTOR_IDS.antigravity),
    claudeCode: vendor(EXECUTOR_IDS.claudeCode),
    codex: vendor("codex"),
    grokCli: vendor(EXECUTOR_IDS.grokCli),
    ...(launchAuthorization === undefined ? {} : { launchAuthorization }),
    maiaAgent: vendor(EXECUTOR_IDS.maiaAgent),
    managedPi: managedPiAuthorizationForRequest(request, launchAuthorization),
    pi: vendor(EXECUTOR_IDS.pi),
    piRpc: piRpcAuthorizationForRequest(request, launchAuthorization),
    request,
    skills: skillsAuthorizationForRequest(request, launchAuthorization),
  };
};

const selectAuthorization = (
  request: ProcessResourceLaunchRequest,
  targetTriple: ProcessHostTargetTriple,
  launchAuthorization?: ProcessLaunchAuthorization,
): AuthorizationSelection => {
  const attachment = selectInvocationAttachment(
    request,
    targetTriple,
    launchAuthorization,
  );
  if (attachment.state === "invalid") return attachment;
  const lifecycle = lifecycleSelection(request, launchAuthorization);
  if (invalidLifecycleAuthorization(lifecycle)) return { state: "invalid" };
  const authorization = selectedAuthorization({
    antigravity: lifecycle.antigravity,
    claudeCode: lifecycle.claudeCode,
    codex: lifecycle.codex,
    grokCli: lifecycle.grokCli,
    invocationAttachment: attachment.authorization?.invocationAttachment,
    maiaAgent: lifecycle.maiaAgent,
    managedPi: lifecycle.managedPi,
    pi: lifecycle.pi,
    piRpc: lifecycle.piRpc,
    skills: lifecycle.skills,
  });
  return {
    ...(authorization === undefined ? {} : { authorization }),
    state: "valid",
  };
};

const selectNormalizedLaunch = (
  request: ProcessResourceLaunchRequest,
  targetTriple: ProcessHostTargetTriple,
  launchAuthorization?: ProcessLaunchAuthorization,
): SelectedLaunch => {
  const selection = selectAuthorization(
    request,
    targetTriple,
    launchAuthorization,
  );
  if (selection.state === "invalid") {
    return invalidLaunch(selection.error ?? codexDenied());
  }
  return {
    ...(selection.authorization === undefined
      ? {}
      : { authorization: selection.authorization }),
    request: {
      ...request,
      selectedTier: selectedTierFor(request, targetTriple),
    },
    state: "valid",
  };
};

const selectRegisteredLaunch = (
  input: SelectRegisteredLaunchInput,
): SelectedLaunch => {
  const normalized = normalizeProcessLaunch(input.request);
  if (normalized.state === "invalid") return invalidLaunch(normalized.error);
  if (
    input.launchAuthorization?.invocationAttachment !== undefined &&
    input.targetTriple !== "darwin-arm64"
  ) {
    return invalidLaunch(inheritedHandleUnsupported());
  }
  if (!isQualifiedRuntime(input.targetTriple, input.runtimeIdentity)) {
    return invalidLaunch(
      managerError("A qualified Maia native process host is unavailable."),
    );
  }
  if (
    input.request.owner.kind === "skills-listing" &&
    !isLinuxProcessHostTarget(input.targetTriple)
  ) {
    return invalidLaunch(
      managerError("The Skills listing runs on a Linux host."),
    );
  }
  return selectNormalizedLaunch(
    normalized.request,
    input.targetTriple,
    input.launchAuthorization,
  );
};

const validPrepared = (
  prepared: NativeProcessHostPrepared,
  state: NativeManagerState,
  request: RegisteredProcessResourceLaunchRequest,
): boolean =>
  prepared.targetTriple === state.targetTriple &&
  prepared.selectedTier === request.selectedTier &&
  validProcessHostCapabilityForTier(
    prepared.capabilityBitmap,
    prepared.selectedTier,
  );

type RegisterPreparedInput = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly permit: Ref.Ref<PermitDisposition>;
  readonly prepared: NativeProcessHostPrepared;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly state: NativeManagerState;
};

const makePreparedEntry = (
  input: RegisterPreparedInput,
  lifecycle: Ref.Ref<NativeEntryLifecycle>,
  treeId: string,
): NativeManagerEntry => ({
  ...(input.authorization === undefined
    ? {}
    : { authorization: input.authorization }),
  capabilityBitmap: input.prepared.capabilityBitmap,
  lifecycle,
  permit: input.permit,
  request: input.request,
  treeId,
});

/**
 * Names the memory cap a Session's tree runs under when the tree starts, so
 * the observability log explains a kill at that cap (SELF-FU12).
 */
const logSessionTreeRegistered = (entry: NativeManagerEntry) => {
  const { limits, owner } = entry.request;
  return owner.sessionId === undefined
    ? Effect.void
    : Effect.logInfo(
        "maia.node.process_resource_session_tree_registered",
        new Map<string, unknown>([
          ["maximumMemoryBytes", limits.maximumMemoryBytes],
          ["ownerKind", owner.kind],
          ["sessionId", owner.sessionId],
          ["treeId", entry.treeId],
        ]),
      );
};

const trackRegisteredEntry = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
) {
  yield* Ref.update(state.accounting, (current) => ({
    ...current,
    activeTrees: current.activeTrees + 1,
    trackedTreeIds: new Set(current.trackedTreeIds).add(entry.treeId),
  }));
  yield* recordActiveTrees(
    (yield* Ref.get(state.accounting)).trackedTreeIds.size,
  );
  yield* recordProcessOutcome("registered");
  yield* logSessionTreeRegistered(entry);
});

const registerPreparedEntry = Effect.fn(
  "ProcessResourceManager.registerPrepared",
)(function* (
  input: RegisterPreparedInput,
): Effect.fn.Return<NativeManagerEntry, NodeRuntimeError> {
  if (!validPrepared(input.prepared, input.state, input.request)) {
    return yield* Effect.fail(
      managerError("The native process-host capability is not admitted."),
    );
  }
  const treeId = `process_${randomUUID().replaceAll("-", "")}`;
  const attachment = input.authorization?.invocationAttachment;
  if (attachment !== undefined) {
    const parentOwnerId = attachment.parentProcessOwnerId;
    if (
      (parentOwnerId !== undefined &&
        !input.state.attachmentOwners.has(parentOwnerId)) ||
      input.state.attachmentOwners.has(attachment.processOwnerId)
    ) {
      return yield* Effect.fail(attachmentDenied());
    }
    input.state.attachmentOwners.set(attachment.processOwnerId, treeId);
  }
  const entry = makePreparedEntry(
    input,
    yield* Ref.make(initialLifecycle()),
    treeId,
  );
  input.state.entries.set(treeId, entry);
  yield* trackRegisteredEntry(input.state, entry);
  return entry;
});

type NativeSettlement = {
  readonly cleanup?: ProcessCleanupOutcome;
  readonly exit: ManagedProcessExit;
};

type SettlementClaim = {
  readonly clean: boolean;
  readonly reason: ProcessTerminationReason;
};

const claimSettlement = (
  entry: NativeManagerEntry,
  settlement: NativeSettlement,
) =>
  Ref.modify<NativeEntryLifecycle, SettlementClaim | undefined>(
    entry.lifecycle,
    (current) => {
      if (current.settled) return [undefined, current];
      const reason = settlementReason(
        current.terminationReason,
        settlement.exit,
      );
      const clean = settlement.cleanup?.state === "clean";
      return [
        { clean, reason },
        {
          ...current,
          cleanup: clean
            ? { reason, state: "terminated" as const }
            : { reason, state: "cleanup_unknown" as const },
          exit: settlement.exit,
          settled: true,
        },
      ];
    },
  );

const authorizationTerminalReason = (
  claim: SettlementClaim,
): "cleanup_unknown" | "completed" | "failed" | "revoked_after_start" => {
  if (!claim.clean) return "cleanup_unknown";
  if (claim.reason === "authorization_revoked") return "revoked_after_start";
  return claim.reason === "host_failure" ? "failed" : "completed";
};

const forgetAttachmentOwner = (
  state: NativeManagerState,
  entry: NativeManagerEntry,
): void => {
  const processOwnerId =
    entry.authorization?.invocationAttachment?.processOwnerId;
  if (processOwnerId !== undefined) {
    state.attachmentOwners.delete(processOwnerId);
  }
};

const lifecycleAuthorization = (authorization?: ProcessLaunchAuthorization) =>
  suppliedVendorLaunchAuthorizations(authorization)[0] ?? authorization?.piRpc;

const settleLaunchFailure = (authorization?: ProcessLaunchAuthorization) =>
  lifecycleAuthorization(authorization)?.onLaunchFailed("failed") ??
  Effect.void;

const settleAuthorizedLifecycle = (
  entry: NativeManagerEntry,
  reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
) => {
  const authorization = lifecycleAuthorization(entry.authorization);
  if (authorization === undefined) return Effect.void;
  return authorization.onTreeSettled(reason);
};

const releaseCleanSettlement = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  claim: SettlementClaim,
) {
  yield* Ref.update(state.accounting, (current) => {
    const trackedTreeIds = new Set(current.trackedTreeIds);
    const watcherTreeIds = new Set(current.watcherTreeIds);
    trackedTreeIds.delete(entry.treeId);
    watcherTreeIds.delete(entry.treeId);
    return {
      ...current,
      activeTrees: current.activeTrees - 1,
      admissionUsedTrees: current.admissionUsedTrees - 1,
      trackedTreeIds,
      watcherTreeIds,
    };
  });
  forgetAttachmentOwner(state, entry);
  state.entries.delete(entry.treeId);
  yield* Ref.set(entry.permit, "released");
  yield* recordProcessOutcome(`terminated:${claim.reason}`);
});

const fenceUnknownSettlement = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  claim: SettlementClaim,
) {
  yield* Ref.update(state.accounting, (current) => {
    const watcherTreeIds = new Set(current.watcherTreeIds);
    watcherTreeIds.delete(entry.treeId);
    return {
      ...current,
      activeTrees: current.activeTrees - 1,
      cleanupUnknownTrees: current.cleanupUnknownTrees + 1,
      fencedTrees: current.fencedTrees + 1,
      watcherTreeIds,
    };
  });
  forgetAttachmentOwner(state, entry);
  yield* Ref.set(entry.permit, "fenced");
  yield* recordProcessOutcome("cleanup_unknown");
  yield* Effect.logError(
    "maia.node.process_resource_cleanup_unknown",
    new Map<string, unknown>([
      ["ownerKind", entry.request.owner.kind],
      ["reason", claim.reason],
      ["treeId", entry.treeId],
    ]),
  );
});

const logAuthorizationSettlementFailure = (
  entry: NativeManagerEntry,
  phase: "tree_settled_clean" | "tree_settled_cleanup_unknown",
) =>
  Effect.logError(
    "maia.node.process_resource_authorization_settlement_failed",
    new Map<string, unknown>([
      ["ownerKind", entry.request.owner.kind],
      ["phase", phase],
      ["treeId", entry.treeId],
    ]),
  );

const settleCleanEntry = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  claim: SettlementClaim,
) {
  const terminalReason = authorizationTerminalReason(claim);
  const settled = yield* Effect.result(
    settleAuthorizedLifecycle(entry, terminalReason),
  );
  if (settled._tag === "Success") {
    yield* releaseCleanSettlement(state, entry, claim);
    return;
  }
  yield* logAuthorizationSettlementFailure(entry, "tree_settled_clean");
  yield* Effect.result(settleAuthorizedLifecycle(entry, "cleanup_unknown"));
  yield* Ref.update(entry.lifecycle, (current) => ({
    ...current,
    cleanup: { reason: claim.reason, state: "cleanup_unknown" as const },
  }));
  yield* fenceUnknownSettlement(state, entry, claim);
});

const settleUnknownEntry = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  claim: SettlementClaim,
) {
  const settled = yield* Effect.result(
    settleAuthorizedLifecycle(entry, "cleanup_unknown"),
  );
  if (settled._tag !== "Success") {
    yield* logAuthorizationSettlementFailure(
      entry,
      "tree_settled_cleanup_unknown",
    );
  }
  yield* fenceUnknownSettlement(state, entry, claim);
});

const settleEntry = Effect.fn("ProcessResourceManager.settleNativeEntry")(
  function* (
    state: NativeManagerState,
    entry: NativeManagerEntry,
    settlement: NativeSettlement,
  ) {
    const claim = yield* claimSettlement(entry, settlement);
    if (claim === undefined) return;
    yield* claim.clean
      ? settleCleanEntry(state, entry, claim)
      : settleUnknownEntry(state, entry, claim);
    yield* recordActiveTrees(
      (yield* Ref.get(state.accounting)).trackedTreeIds.size,
    );
  },
);

const failedExit = (protocol: boolean): ManagedProcessExit => ({
  reason: protocol ? "host_protocol_failed" : "host_failed",
  state: "failed",
});

const settlementFrom = (
  exit: Result.Result<ManagedProcessExit, NodeRuntimeError>,
  cleanup: Result.Result<ProcessCleanupOutcome, NodeRuntimeError>,
): NativeSettlement => ({
  ...(cleanup._tag === "Success" ? { cleanup: cleanup.success } : {}),
  exit: exit._tag === "Success" ? exit.success : failedExit(true),
});

// A watcher lives for the complete child lifetime. The adapter owns one
// standalone scoped lifecycle span, so this waiter keeps no launch stack.
const watchEntry = Effect.fnUntraced(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
) {
  yield* Ref.update(state.accounting, (current) => ({
    ...current,
    watcherTreeIds: new Set(current.watcherTreeIds).add(entry.treeId),
  }));
  return yield* Effect.gen(function* () {
    const process_ = entry.process;
    if (process_ === undefined) return;
    const exit = yield* Effect.result(process_.exit);
    const cleanup = yield* Effect.result(process_.cleanup);
    yield* settleEntry(state, entry, settlementFrom(exit, cleanup)).pipe(
      Effect.uninterruptible,
    );
  }).pipe(
    Effect.ensuring(
      Ref.update(state.accounting, (current) => {
        const watcherTreeIds = new Set(current.watcherTreeIds);
        watcherTreeIds.delete(entry.treeId);
        return { ...current, watcherTreeIds };
      }),
    ),
  );
});

const setTerminationReason = (
  entry: NativeManagerEntry,
  reason: ProcessTerminationReason,
) =>
  Ref.update(entry.lifecycle, (current) => ({
    ...current,
    terminationReason: current.terminationReason ?? reason,
  }));

const terminateRunningProcess = Effect.fn(
  "ProcessResourceManager.terminateRunningNative",
)(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  process_: NativeProcessHostProcess,
): Effect.fn.Return<ProcessCleanupOutcome, NodeRuntimeError> {
  const cleanup = yield* Effect.result(process_.terminate);
  const exit = yield* Effect.result(process_.exit);
  if (entry.watcher !== undefined) {
    yield* Fiber.interrupt(entry.watcher);
  }
  yield* settleEntry(state, entry, settlementFrom(exit, cleanup)).pipe(
    Effect.uninterruptible,
  );
  if (cleanup._tag === "Failure") {
    return yield* Effect.fail(cleanup.failure);
  }
  const lifecycle = yield* Ref.get(entry.lifecycle);
  if (lifecycle.cleanup.state === "cleanup_unknown") {
    return { reason: "cleanup_unknown", state: "unknown" };
  }
  return cleanup.success;
});

const terminateEntry = Effect.fn("ProcessResourceManager.terminateNative")(
  function* (
    state: NativeManagerState,
    entry: NativeManagerEntry,
    reason: ProcessTerminationReason,
  ): Effect.fn.Return<ProcessCleanupOutcome, NodeRuntimeError> {
    yield* setTerminationReason(entry, reason);
    const process_ = entry.process;
    if (process_ === undefined) {
      yield* settleEntry(state, entry, {
        exit: failedExit(true),
      }).pipe(Effect.uninterruptible);
      return { reason: "cleanup_unknown", state: "unknown" };
    }
    const lifecycle = yield* Ref.get(entry.lifecycle);
    if (lifecycle.settled) {
      if (lifecycle.cleanup.state === "cleanup_unknown") {
        return { reason: "cleanup_unknown", state: "unknown" };
      }
      return yield* process_.cleanup;
    }
    return yield* terminateRunningProcess(state, entry, process_);
  },
);

const revokeVendorAuthorization = Effect.fn(
  "ProcessResourceManager.revokeVendorAuthorization",
)(function* (
  state: NativeManagerState,
  input: {
    readonly authorizationRevision: string;
    readonly integration: VendorIntegration;
  },
): Effect.fn.Return<{
  readonly matchedTrees: number;
  readonly state: "clean" | "cleanup_unknown";
}> {
  const entries = [...state.entries.values()].filter(
    (entry) =>
      vendorLaunchAuthorization(entry.authorization, input.integration)
        ?.authorizationRevision === input.authorizationRevision,
  );
  const results = yield* Effect.forEach(
    entries,
    (entry) =>
      terminateEntry(state, entry, "authorization_revoked").pipe(Effect.result),
    { concurrency: 1 },
  );
  const clean = results.every(
    (result) => result._tag === "Success" && result.success.state === "clean",
  );
  return {
    matchedTrees: entries.length,
    state: clean ? "clean" : "cleanup_unknown",
  };
});

const revokePiRpcAuthorization = Effect.fn(
  "ProcessResourceManager.revokePiRpcAuthorization",
)(function* (
  state: NativeManagerState,
  authorizationRevision: string,
): Effect.fn.Return<{
  readonly matchedTrees: number;
  readonly state: "clean" | "cleanup_unknown";
}> {
  const entries = [...state.entries.values()].filter(
    (entry) =>
      entry.authorization?.piRpc?.authorizationRevision ===
      authorizationRevision,
  );
  const results = yield* Effect.forEach(
    entries,
    (entry) =>
      terminateEntry(state, entry, "authorization_revoked").pipe(Effect.result),
    { concurrency: 1 },
  );
  const clean = results.every(
    (result) => result._tag === "Success" && result.success.state === "clean",
  );
  return {
    matchedTrees: entries.length,
    state: clean ? "clean" : "cleanup_unknown",
  };
});

const currentSnapshot = Effect.fn("ProcessResourceManager.nativeSnapshot")(
  function* (
    state: NativeManagerState,
    entry: NativeManagerEntry,
    process_: NativeProcessHostProcess,
  ) {
    const snapshot = yield* process_.latestSnapshot;
    const lifecycle = yield* Ref.get(entry.lifecycle);
    const observedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    return projectNativeHostSnapshot({
      capability: nativeHostCapability(
        process_.capabilityBitmap,
        entry.request.selectedTier,
        state.targetTriple,
      ),
      lifecycle,
      observedAt,
      ...(snapshot === undefined ? {} : { snapshot }),
      targetSource: nativeHostTargetSource(
        state.targetTriple,
        entry.request.selectedTier,
      ),
      treeId: entry.treeId,
    });
  },
);

const recentSnapshots = Effect.fn(
  "ProcessResourceManager.nativeRecentSnapshots",
)(function* (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  process_: NativeProcessHostProcess,
) {
  const snapshots = yield* process_.recentSnapshots;
  const lifecycle = yield* Ref.get(entry.lifecycle);
  if (snapshots.length === 0) {
    return [yield* currentSnapshot(state, entry, process_)];
  }
  return snapshots.map((snapshot) =>
    projectNativeHostSnapshot({
      capability: nativeHostCapability(
        process_.capabilityBitmap,
        entry.request.selectedTier,
        state.targetTriple,
      ),
      lifecycle,
      observedAt: snapshot.observedAt,
      snapshot,
      targetSource: nativeHostTargetSource(
        state.targetTriple,
        entry.request.selectedTier,
      ),
      treeId: entry.treeId,
    }),
  );
});

const terminalClose = Effect.fn("ProcessResourceManager.terminalClose")(
  function* (
    entry: NativeManagerEntry,
    control: ManagedTerminalControl,
    input: Parameters<ManagedTerminalControl["close"]>[0],
  ) {
    yield* setTerminationReason(entry, "manual");
    return yield* control.close(input);
  },
);

const terminalResize = Effect.fn("ProcessResourceManager.terminalResize")(
  function* (
    control: ManagedTerminalControl,
    input: Parameters<ManagedTerminalControl["resize"]>[0],
  ) {
    return yield* control.resize(input);
  },
);

const terminalSignal = Effect.fn("ProcessResourceManager.terminalSignal")(
  function* (
    control: ManagedTerminalControl,
    input: Parameters<ManagedTerminalControl["signal"]>[0],
  ) {
    return yield* control.signal(input);
  },
);

const terminalWrite = Effect.fn("ProcessResourceManager.terminalWrite")(
  function* (
    control: ManagedTerminalControl,
    input: Parameters<ManagedTerminalControl["write"]>[0],
  ) {
    return yield* control.write(input);
  },
);

const managedTerminalControl = (
  entry: NativeManagerEntry,
  control: ManagedTerminalControl,
): ManagedTerminalControl => ({
  close: (input) => terminalClose(entry, control, input),
  resize: (input) => terminalResize(control, input),
  signal: (input) => terminalSignal(control, input),
  write: (input) => terminalWrite(control, input),
});

const managedProcessBase = (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  process_: NativeProcessHostProcess,
): Omit<
  ManagedProcess,
  "control" | "standardInput" | "terminalControl" | "terminate"
> => ({
  capability: nativeHostCapability(
    process_.capabilityBitmap,
    entry.request.selectedTier,
    state.targetTriple,
  ),
  exit: process_.exit,
  latestSnapshot: currentSnapshot(state, entry, process_),
  recentSnapshots: recentSnapshots(state, entry, process_),
  samplingDiagnostics: process_.samplingDiagnostics.pipe(
    Effect.map(projectNativeHostSamplingDiagnostics),
  ),
  standardError: process_.standardError,
  standardOutput: process_.standardOutput,
  treeId: entry.treeId,
});

const managedInteractiveProcess = (
  base: ReturnType<typeof managedProcessBase>,
  entry: NativeManagerEntry,
  process_: NativeProcessHostProcess,
): ManagedProcess | undefined => {
  const { cleanup, standardInput, terminalControl } = process_;
  if (terminalControl === undefined || standardInput !== undefined) return;
  return {
    ...base,
    cleanup,
    control: "interactive-terminal",
    terminalControl: managedTerminalControl(entry, terminalControl),
  };
};

const managedOrdinaryProcess = (input: {
  readonly base: ReturnType<typeof managedProcessBase>;
  readonly entry: NativeManagerEntry;
  readonly process_: NativeProcessHostProcess;
  readonly state: NativeManagerState;
}): ManagedProcess | undefined => {
  const { base, entry, process_, state } = input;
  if (process_.terminalControl === undefined) {
    return {
      ...base,
      control: "process",
      ...(process_.standardInput === undefined
        ? {}
        : { standardInput: process_.standardInput }),
      terminate: terminateEntry(state, entry, "manual"),
    };
  }
  return undefined;
};

const managedProcess = (
  state: NativeManagerState,
  entry: NativeManagerEntry,
  process_: NativeProcessHostProcess,
): ManagedProcess | undefined => {
  const base = managedProcessBase(state, entry, process_);
  return entry.request.owner.kind === "interactive-terminal"
    ? managedInteractiveProcess(base, entry, process_)
    : managedOrdinaryProcess({ base, entry, process_, state });
};

const failLaunch = Effect.fn("ProcessResourceManager.failNativeLaunch")(
  function* (input: {
    readonly authorization?: ProcessLaunchAuthorization;
    readonly entry?: NativeManagerEntry;
    readonly permit: Ref.Ref<PermitDisposition>;
    readonly request: RegisteredProcessResourceLaunchRequest;
    readonly state: NativeManagerState;
  }) {
    if (input.entry === undefined) {
      const settled = yield* Effect.result(
        settleLaunchFailure(input.authorization),
      );
      if (settled._tag === "Success") {
        yield* releasePermit(input.state, input.permit);
      } else {
        yield* Ref.set(input.permit, "fenced");
        yield* Ref.update(input.state.accounting, (current) => ({
          ...current,
          fencedTrees: current.fencedTrees + 1,
        }));
      }
      return;
    }
    yield* settleEntry(input.state, input.entry, {
      exit: failedExit(true),
    }).pipe(Effect.uninterruptible);
  },
);

type NativeLaunchInput = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly permit: Ref.Ref<PermitDisposition>;
  readonly registered: Ref.Ref<Option.Option<NativeManagerEntry>>;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly state: NativeManagerState;
};

const verifySkillsBeforeStart = (skills: SkillsLaunchAuthorization) =>
  verifySkillsPackage(skills.artifact).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.mapError(() =>
      managerError("The bundled Skills CLI changed before process start."),
    ),
  );

const authorizePreparedEntry = Effect.fnUntraced(function* (
  entry: NativeManagerEntry,
  prepared: NativeProcessHostPrepared,
) {
  const managedPi = entry.authorization?.managedPi;
  if (managedPi !== undefined) {
    yield* Effect.try({
      catch: () =>
        managerError("The managed Pi artifact changed before process start."),
      try: () => {
        verifyResolvedManagedPiWorkerArtifact(managedPi.artifact);
      },
    });
    return;
  }
  const skills = entry.authorization?.skills;
  if (skills !== undefined) return yield* verifySkillsBeforeStart(skills);
  const authorization = lifecycleAuthorization(entry.authorization);
  if (authorization === undefined) return;
  const started = yield* Effect.result(
    authorization.onPreparedToStart(entry.treeId, prepared.containment),
  );
  if (started._tag === "Failure") yield* Effect.fail(started.failure);
});

const registerNativePrepared = (
  input: NativeLaunchInput,
  prepared: NativeProcessHostPrepared,
) =>
  Effect.gen(function* () {
    if (Option.isSome(yield* Ref.get(input.registered))) {
      return yield* Effect.fail(
        managerError("The native process was registered more than once."),
      );
    }
    const entry = yield* registerPreparedEntry({ ...input, prepared });
    yield* Ref.set(input.registered, Option.some(entry));
    yield* authorizePreparedEntry(entry, prepared);
    return { treeId: entry.treeId };
  }).pipe(Effect.uninterruptible);

const finishFailedLaunch = (input: NativeLaunchInput, failed: boolean) =>
  failed
    ? Ref.get(input.registered).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.flatMap((entry) => failLaunch({ ...input, entry })),
      )
    : Effect.void;

const verifyAttachmentManagerOwnership = (
  state: NativeManagerState,
  attachment: NonNullable<ProcessLaunchAuthorization["invocationAttachment"]>,
): Effect.Effect<void, NodeRuntimeError> => {
  const parent = attachment.parentProcessOwnerId;
  return (parent !== undefined && !state.attachmentOwners.has(parent)) ||
    state.attachmentOwners.has(attachment.processOwnerId)
    ? Effect.fail(attachmentDenied())
    : Effect.void;
};

/** What a Terminal's launch asks of its helper to keep the tree: a lease, and where the helper must live. */
type TerminalKeep = {
  readonly lease?: ProcessHostLease;
  readonly placement?: string;
};

/** Says that a Terminal ends with its Node, and why. */
const logTerminalEndsWithNode = (reason: HelperPlacementRefusal) => {
  const line = `maia.node.terminal.keep_unavailable: ${reason}; this Terminal ends with the Node`;
  return reason === "not_two_unit_layout"
    ? Effect.logInfo(line)
    : Effect.logWarning(line);
};

/**
 * A Terminal on a Linux helper keeps its tree for the policy's lease when its
 * Node goes away, where the helper can live in the helper unit's cgroup (the
 * service manager then leaves it running) or where a test forces the lease.
 * Without either the Terminal ends with the Node, as it did before.
 */
const terminalKeepFor = Effect.fnUntraced(function* (
  input: NativeLaunchInput,
): Effect.fn.Return<TerminalKeep> {
  if (
    input.request.owner.kind !== "interactive-terminal" ||
    !isLinuxProcessHostTarget(input.state.targetTriple)
  ) {
    return {};
  }
  const placement = yield* input.state.placement;
  if (placement.state === "unavailable" && !input.state.keepTerminals) {
    yield* logTerminalEndsWithNode(placement.reason);
    return {};
  }
  return {
    lease: {
      milliseconds: processResourcePolicy.helperLeaseDefaultMilliseconds,
      token: randomBytes(PROCESS_HOST_LEASE_TOKEN_BYTES),
    },
    ...(placement.state === "placed" ? { placement: placement.cgroup } : {}),
  };
});

/** The lease the helper holds, when the launch asked for one and the adapter took it. */
const heldTerminalLease = (
  input: NativeLaunchInput,
  process_: NativeProcessHostProcess,
  asked: ProcessHostLease | undefined,
): ManagedTerminalLease | undefined =>
  asked === undefined || process_.lease === undefined
    ? undefined
    : {
        adoption: {
          capabilityBitmap: process_.capabilityBitmap,
          nonce: process_.lease.nonce,
          selectedTier: input.request.selectedTier,
          targetTriple: input.state.targetTriple,
          token: asked.token,
        },
        keep: process_.lease.keep,
      };

type LaunchedNativeProcess = {
  readonly lease?: ManagedTerminalLease;
  readonly process_: NativeProcessHostProcess;
};

const launchNativeProcess = Effect.fnUntraced(function* (
  input: NativeLaunchInput,
): Effect.fn.Return<LaunchedNativeProcess, NodeRuntimeError, Scope.Scope> {
  const attachment = input.authorization?.invocationAttachment;
  if (attachment !== undefined) {
    yield* requireInvocationAttachmentLaunchAuthorization(
      attachment,
      input.request.owner,
    );
    yield* verifyAttachmentManagerOwnership(input.state, attachment);
  }
  const { lease: asked, placement } = yield* terminalKeepFor(input);
  const process_ = yield* input.state.adapter
    .launch({
      ...(input.authorization === undefined
        ? {}
        : { authorization: input.authorization }),
      ...(asked === undefined ? {} : { lease: asked }),
      ...(placement === undefined ? {} : { placement }),
      registerPrepared: (prepared) => registerNativePrepared(input, prepared),
      request: input.request,
      targetTriple: input.state.targetTriple,
    })
    .pipe(
      Effect.onExit((exit) => finishFailedLaunch(input, Exit.isFailure(exit))),
    );
  return { lease: heldTerminalLease(input, process_, asked), process_ };
});

type NativeAdoptInput = Pick<
  NativeLaunchInput,
  "permit" | "registered" | "request" | "state"
> & { readonly adoption: ManagedTerminalAdoption };

const adoptNativeProcess = (input: NativeAdoptInput) =>
  input.state.adapter
    .adopt({
      nonce: input.adoption.nonce,
      prepared: {
        capabilityBitmap: input.adoption.capabilityBitmap,
        selectedTier: input.adoption.selectedTier,
        targetTriple: input.state.targetTriple,
      },
      registerPrepared: (prepared) => registerNativePrepared(input, prepared),
      request: input.request,
      token: input.adoption.token,
    })
    .pipe(
      Effect.onExit((exit) => finishFailedLaunch(input, Exit.isFailure(exit))),
    );

type RestoreInterruptibility = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) => Effect.Effect<TValue, TError, TRequirements>;

/**
 * A Terminal's lease, whose `keep` also marks the entry, so closing the manager
 * leaves a tree its holder kept to the helper.
 */
const withKeptLease = (
  entry: NativeManagerEntry,
  managed: ManagedProcess,
  lease?: ManagedTerminalLease,
): ManagedProcess =>
  lease === undefined || managed.control !== "interactive-terminal"
    ? managed
    : {
        ...managed,
        lease: {
          adoption: lease.adoption,
          keep: Effect.sync(() => {
            entry.kept = true;
          }).pipe(Effect.andThen(lease.keep)),
        },
      };

const attachNativeProcess = Effect.fnUntraced(function* (input: {
  readonly entry: NativeManagerEntry;
  readonly lease?: ManagedTerminalLease;
  readonly process_: NativeProcessHostProcess;
  readonly state: NativeManagerState;
}): Effect.fn.Return<ManagedProcess, NodeRuntimeError> {
  const { entry, lease, process_, state } = input;
  entry.process = process_;
  if (
    process_.treeId !== entry.treeId ||
    process_.capabilityBitmap !== entry.capabilityBitmap
  ) {
    yield* Effect.result(terminateEntry(state, entry, "host_failure"));
    return yield* Effect.fail(
      managerError("The native process did not match its registration."),
    );
  }
  entry.watcher = yield* FiberSet.run(state.fibers, watchEntry(state, entry));
  const managed = managedProcess(state, entry, process_);
  if (managed === undefined) {
    yield* Effect.result(terminateEntry(state, entry, "host_failure"));
    return yield* Effect.fail(
      managerError("The native process exposed an invalid control authority."),
    );
  }
  return withKeptLease(entry, managed, lease);
});

type AttachRegisteredInput = {
  readonly lease?: ManagedTerminalLease;
  readonly notRegistered: NodeRuntimeError;
  readonly permit: Ref.Ref<PermitDisposition>;
  readonly process_: NativeProcessHostProcess;
  readonly registered: Ref.Ref<Option.Option<NativeManagerEntry>>;
  readonly state: NativeManagerState;
};

/** Attaches a launched or adopted process to the entry it registered; no entry releases the admission. */
const attachRegisteredProcess = Effect.fnUntraced(function* (
  input: AttachRegisteredInput,
): Effect.fn.Return<ManagedProcess, NodeRuntimeError> {
  const { lease, notRegistered, permit, process_, registered, state } = input;
  const entry = Option.getOrUndefined(yield* Ref.get(registered));
  if (entry === undefined) {
    yield* releasePermit(state, permit);
    return yield* Effect.fail(notRegistered);
  }
  return yield* attachNativeProcess({ entry, lease, process_, state });
});

type PerformNativeSpawnInput = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly restore: RestoreInterruptibility;
  readonly state: NativeManagerState;
};

const performNativeSpawn = Effect.fnUntraced(function* (
  input: PerformNativeSpawnInput,
): Effect.fn.Return<ManagedProcess, NodeRuntimeError, Scope.Scope> {
  const { restore, ...launch } = input;
  const permit = yield* requireAdmission(launch.state);
  const registered = yield* Ref.make(Option.none<NativeManagerEntry>());
  yield* verifyProcessLaunchAuthority(launch.request).pipe(
    Effect.onError(() => releasePermit(launch.state, permit)),
  );
  const { lease, process_ } = yield* restore(
    launchNativeProcess({ ...launch, permit, registered }),
  );
  return yield* attachRegisteredProcess({
    lease,
    notRegistered: managerError("The native process was not registered."),
    permit,
    process_,
    registered,
    state: launch.state,
  });
});

type AdoptNativeInput = {
  readonly adoption: ManagedTerminalAdoption;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtimeIdentity: NativeManagerRuntimeIdentity;
  readonly state: NativeManagerState;
};

const adoptionNotAdmitted = (): NodeRuntimeError =>
  managerError("The native process adoption is not admitted.");

type EarlierOutput = Pick<
  ManagedAdoptedTerminalProcess,
  "earlierOutputBytes" | "firstFrameIndex"
>;

/** What the helper said about the output earlier Nodes took, handed on whole. */
const earlierOutputOf = ({
  earlierOutputBytes,
  firstFrameIndex,
}: EarlierOutput): EarlierOutput => ({ earlierOutputBytes, firstFrameIndex });

const adoptRegistered = Effect.fnUntraced(function* (input: {
  readonly adoption: ManagedTerminalAdoption;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly restore: RestoreInterruptibility;
  readonly state: NativeManagerState;
}): Effect.fn.Return<
  ManagedAdoptedTerminalProcess,
  NodeRuntimeError,
  Scope.Scope
> {
  const { adoption, request, restore, state } = input;
  const permit = yield* requireAdmission(state);
  const registered = yield* Ref.make(Option.none<NativeManagerEntry>());
  const process_ = yield* restore(
    adoptNativeProcess({ adoption, permit, registered, request, state }),
  );
  const managed = yield* attachRegisteredProcess({
    lease: { adoption, keep: process_.lease?.keep ?? Effect.void },
    notRegistered: adoptionNotAdmitted(),
    permit,
    process_,
    registered,
    state,
  });
  return managed.control === "interactive-terminal"
    ? { ...managed, ...earlierOutputOf(process_) }
    : yield* Effect.fail(adoptionNotAdmitted());
});

/**
 * An adopted tree is the Terminal of a helper that kept it, so the request must
 * be a Terminal and the helper's answers those of this manager's target.
 */
const adoptNative = Effect.fnUntraced(function* (
  input: AdoptNativeInput,
): Effect.fn.Return<
  ManagedAdoptedTerminalProcess,
  NodeRuntimeError,
  Scope.Scope
> {
  const selected = selectRegisteredLaunch({
    request: input.request,
    runtimeIdentity: input.runtimeIdentity,
    targetTriple: input.state.targetTriple,
  });
  if (selected.state === "invalid") return yield* Effect.fail(selected.error);
  if (
    selected.request.owner.kind !== "interactive-terminal" ||
    input.adoption.targetTriple !== input.state.targetTriple ||
    input.adoption.selectedTier !== selected.request.selectedTier
  ) {
    return yield* Effect.fail(adoptionNotAdmitted());
  }
  return yield* Effect.uninterruptibleMask((restore) =>
    adoptRegistered({
      adoption: input.adoption,
      request: selected.request,
      restore,
      state: input.state,
    }),
  );
});

// The public spawn records one standalone span below. These internal launch
// phases skip tracing so scoped finalizers and lifetime fibers do not keep a
// complete per-tree span/stack chain for the process lifetime.
type SpawnNativeInput = {
  readonly launchAuthorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtimeIdentity: NativeManagerRuntimeIdentity;
  readonly state: NativeManagerState;
};

const spawnNative = Effect.fnUntraced(function* (
  input: SpawnNativeInput,
): Effect.fn.Return<ManagedProcess, NodeRuntimeError, Scope.Scope> {
  const selected = selectRegisteredLaunch({
    launchAuthorization: input.launchAuthorization,
    request: input.request,
    runtimeIdentity: input.runtimeIdentity,
    targetTriple: input.state.targetTriple,
  });
  if (selected.state === "invalid") return yield* Effect.fail(selected.error);
  return yield* Effect.uninterruptibleMask((restore) =>
    performNativeSpawn({
      authorization: selected.authorization,
      request: selected.request,
      restore,
      state: input.state,
    }),
  );
});

type SpawnNativeWithSpanInput = {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtimeIdentity: NativeManagerRuntimeIdentity;
  readonly state: NativeManagerState;
  readonly targetTriple: ProcessHostTargetTriple;
};

const spawnNativeWithSpan = (input: SpawnNativeWithSpanInput) =>
  Effect.useSpan(
    "maia.node.process_resource.spawn",
    {
      attributes: Object.fromEntries([
        [
          "maia.process.authorized",
          lifecycleAuthorization(input.authorization) === undefined
            ? "false"
            : "true",
        ],
        ["maia.process.owner_kind", input.request.owner.kind],
        ["maia.process.target_triple", input.targetTriple],
      ]),
      root: true,
    },
    () =>
      spawnNative({
        launchAuthorization: input.authorization,
        request: input.request,
        runtimeIdentity: input.runtimeIdentity,
        state: input.state,
      }),
  );

const trackedEntries = (
  state: NativeManagerState,
  accounting: NativeManagerAccounting,
): readonly NativeManagerEntry[] =>
  [...accounting.trackedTreeIds].flatMap((treeId) => {
    const entry = state.entries.get(treeId);
    return entry === undefined ? [] : [entry];
  });

const observeEntry = (state: NativeManagerState, entry: NativeManagerEntry) =>
  entry.process === undefined
    ? Effect.succeed({ limits: entry.request.limits })
    : currentSnapshot(state, entry, entry.process).pipe(
        Effect.map((snapshot) => ({
          limits: entry.request.limits,
          snapshot,
        })),
      );

const launchBlocker = Effect.fnUntraced(function* (state: NativeManagerState) {
  if (
    nativeHostTargetSource(state.targetTriple, "hard_containment") !==
    "linux_cgroup"
  ) {
    return {};
  }
  const delegation = yield* state.cgroupDelegation;
  if (delegation !== "delegated") return { launchBlocker: delegation };
  const scoped = yield* state.landlockScoped;
  return scoped === "scoped" ? {} : { launchBlocker: scoped };
});

const managerHealth = Effect.fn("ProcessResourceManager.nativeHealth")(
  function* (state: NativeManagerState) {
    const blocker = yield* launchBlocker(state);
    const accounting = yield* Ref.get(state.accounting);
    const observations = yield* Effect.forEach(
      trackedEntries(state, accounting),
      (entry) => observeEntry(state, entry),
      { concurrency: 8 },
    );
    return projectProcessResourceManagerHealth({
      activeTrees: accounting.activeTrees,
      admissionCapacity: processResourcePolicy.maximumActiveTrees,
      admissionUsedTrees: accounting.admissionUsedTrees,
      admissionWarningAvailableTrees:
        processResourcePolicy.admissionWarningAvailableTrees,
      capability: hardContainmentTarget(state.targetTriple)
        ? hardContainmentProcessResourceCapability
        : macosCooperativeProcessResourceCapability,
      cleanupUnknownTrees: accounting.cleanupUnknownTrees,
      fencedTrees: accounting.fencedTrees,
      ...blocker,
      observations: projectProcessResourceObservations(observations),
      trackedTrees: accounting.trackedTreeIds.size,
      watcherFibers: accounting.watcherTreeIds.size,
    });
  },
);

/** A tree its holder kept outlives its manager: the helper ends it when the lease runs out. */
const terminateManager = (state: NativeManagerState) =>
  Effect.forEach(
    [...state.entries.values()].filter((entry) => entry.kept !== true),
    (entry) =>
      Effect.result(terminateEntry(state, entry, "manager_scope_closed")),
    { concurrency: 4, discard: true },
  );

const currentRuntimeIdentity = (): NativeManagerRuntimeIdentity => ({
  architecture: process.arch,
  platform: process.platform,
});

const validateManagerAdapter = (
  adapter: NativeProcessHostAdapterService,
): Effect.Effect<void, NodeRuntimeError> =>
  adapter.admissionAuthority === "process_resource_manager"
    ? Effect.void
    : Effect.fail(
        managerError(
          "The native adapter does not delegate admission to the manager.",
        ),
      );

const makeNativeManagerState = Effect.fnUntraced(function* (
  adapter: NativeProcessHostAdapterService,
  targetTriple: ProcessHostTargetTriple,
): Effect.fn.Return<
  NativeManagerState,
  never,
  CgroupDelegation | LandlockAbi | Scope.Scope
> {
  return {
    accounting: yield* Ref.make<NativeManagerAccounting>({
      activeTrees: 0,
      admissionUsedTrees: 0,
      cleanupUnknownTrees: 0,
      fencedTrees: 0,
      trackedTreeIds: new Set(),
      watcherTreeIds: new Set(),
    }),
    adapter,
    attachmentOwners: new Map(),
    cgroupDelegation: (yield* CgroupDelegation).state,
    entries: new Map(),
    fibers: yield* FiberSet.make(),
    keepTerminals: yield* KeepTerminals,
    landlockScoped: (yield* LandlockAbi).state,
    placement: yield* HelperPlacement,
    targetTriple,
  };
});

const spawnManaged = (input: {
  readonly authorization?: ProcessLaunchAuthorization;
  readonly request: ProcessResourceLaunchRequest;
  readonly runtimeIdentity: NativeManagerRuntimeIdentity;
  readonly state: NativeManagerState;
}) =>
  spawnNativeWithSpan({
    ...(input.authorization === undefined
      ? {}
      : { authorization: input.authorization }),
    request: input.request,
    runtimeIdentity: input.runtimeIdentity,
    state: input.state,
    targetTriple: input.state.targetTriple,
  });

const authorizedSpawnFor =
  (state: NativeManagerState, runtimeIdentity: NativeManagerRuntimeIdentity) =>
  (
    request: ProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) =>
    spawnManaged({ authorization, request, runtimeIdentity, state });

const verifyManagedAttachmentOwner = (
  state: NativeManagerState,
  processOwnerId: string,
): Effect.Effect<void, NodeRuntimeError> =>
  state.attachmentOwners.has(processOwnerId)
    ? Effect.void
    : Effect.fail(attachmentDenied());

const authorizationRevocations = (
  state: NativeManagerState,
): Pick<
  NativeManagerService,
  | typeof processResourceManagerRevokeCodexAuthorization
  | typeof processResourceManagerRevokeIntegrationAuthorization
> => ({
  [processResourceManagerRevokeCodexAuthorization]: (
    authorizationRevision: string,
  ) =>
    revokeVendorAuthorization(state, {
      authorizationRevision,
      integration: "codex",
    }),
  [processResourceManagerRevokeIntegrationAuthorization]: (input) =>
    revokeVendorAuthorization(state, input),
});

const makeNativeManagerService = (
  state: NativeManagerState,
  runtimeIdentity: NativeManagerRuntimeIdentity,
): NativeManagerService => ({
  ...authorizationRevocations(state),
  activeCount: Ref.get(state.accounting).pipe(
    Effect.map(({ trackedTreeIds }) => trackedTreeIds.size),
  ),
  health: managerHealth(state),
  [processResourceManagerAdopt]: (input) =>
    adoptNative({ ...input, runtimeIdentity, state }),
  [processResourceManagerAuthorizedSpawn]: authorizedSpawnFor(
    state,
    runtimeIdentity,
  ),
  [processResourceManagerRevokePiRpcAuthorization]: (
    authorizationRevision: string,
  ) => revokePiRpcAuthorization(state, authorizationRevision),
  [processResourceManagerVerifyInvocationAttachmentOwner]: (processOwnerId) =>
    verifyManagedAttachmentOwner(state, processOwnerId),
  refresh: Ref.get(state.accounting).pipe(
    Effect.map(({ trackedTreeIds }) => trackedTreeIds.size),
    Effect.flatMap(recordActiveTrees),
  ),
  spawn: (request) => spawnManaged({ request, runtimeIdentity, state }),
});

export const makeNativeProcessResourceManager = Effect.fn(
  "ProcessResourceManager.makeNative",
)(function* (
  adapter: NativeProcessHostAdapterService,
  targetTriple: ProcessHostTargetTriple,
  runtimeIdentity: NativeManagerRuntimeIdentity = currentRuntimeIdentity(),
): Effect.fn.Return<
  ProcessResourceManagerService,
  NodeRuntimeError,
  CgroupDelegation | LandlockAbi | Scope.Scope
> {
  yield* validateManagerAdapter(adapter);
  const state = yield* makeNativeManagerState(adapter, targetTriple);
  yield* Effect.addFinalizer(() => terminateManager(state));
  yield* recordActiveTrees(0);
  return makeNativeManagerService(state, runtimeIdentity);
});
