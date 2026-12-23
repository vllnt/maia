import type { Effect, Scope } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";

import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerHealth,
} from "./contract/index.js";
export {
  type ManagedProcessExit,
  type ManagedProcessResourceSnapshot,
  type ManagedProcessSamplingDiagnostics,
  type ManagedProcessSnapshot,
  type ProcessCapabilityAvailability,
  type ProcessCleanupOutcome,
  type ProcessContainmentTier,
  type ProcessOwnerKind,
  type ProcessResourceCapability,
  type ProcessResourceManagerHealth,
  type ProcessResourceObservations,
  type ProcessResourceObservedMetric,
  type ProcessResourceOwner,
  type ProcessResourceSource,
  type ProcessTerminationReason,
  type ProcessTreeSnapshot,
  type ResourceUnavailableReason,
  type ResourceValue,
} from "./contract/index.js";
export {
  type CodexLaunchAuthorization,
  type InvocationAttachmentLaunchAuthorization,
  type ManagedPiLaunchAuthorization,
  type PiRpcLaunchArtifactIdentity,
  type PiRpcLaunchAuthorization,
  type PiRpcNativeSessionIdentity,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type ProcessResourceLimits,
  type ProcessStreamLimits,
  type ProcessTreeContainment,
  type ProcessVouchTargetExpectation,
  type RegisteredProcessResourceLaunchRequest,
  type SkillsLaunchAuthorization,
  type VendorLaunchAuthorization,
} from "./contract/index.js";
export {
  type ManagedAdoptedTerminalProcess,
  type ManagedInteractiveTerminalProcess,
  type ManagedOrdinaryProcess,
  type ManagedProcess,
  type ManagedProcessInput,
  type ManagedTerminalAdoption,
  type ManagedTerminalCloseAcknowledgement,
  type ManagedTerminalControl,
  type ManagedTerminalIdentity,
  type ManagedTerminalLease,
  type ManagedTerminalResizeAcknowledgement,
  type ManagedTerminalSignalAcknowledgement,
  type ManagedTerminalWriteAcknowledgement,
} from "./contract/index.js";

export type ProcessResourceManagerService = {
  readonly activeCount: Effect.Effect<number>;
  readonly health: Effect.Effect<ProcessResourceManagerHealth>;
  readonly refresh: Effect.Effect<void, NodeRuntimeError>;
  readonly spawn: (
    request: ProcessResourceLaunchRequest,
  ) => Effect.Effect<ManagedProcess, NodeRuntimeError, Scope.Scope>;
};
