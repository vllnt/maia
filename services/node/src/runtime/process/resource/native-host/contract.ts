import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import type {
  ManagedProcessExit,
  ManagedProcessInput,
  ManagedTerminalControl,
  ProcessCleanupOutcome,
  ProcessLaunchAuthorization,
  ProcessTreeContainment,
  RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";

import type {
  ProcessHostLease,
  ProcessHostSamplingMetrics,
  ProcessHostSnapshotPayload,
  ProcessHostTargetTriple,
} from "./protocol/index.js";

export type NativeProcessHostPrepared = {
  readonly capabilityBitmap: bigint;
  /** Where the host keeps the tree, when its bootstrap can say. */
  readonly containment?: ProcessTreeContainment;
  readonly selectedTier: RegisteredProcessResourceLaunchRequest["selectedTier"];
  readonly targetTriple: ProcessHostTargetTriple;
};

export type NativeProcessHostObservedSnapshot = ProcessHostSnapshotPayload & {
  readonly observedAt: string;
};

export type NativeProcessHostSamplingDiagnostics = {
  readonly host?: ProcessHostSamplingMetrics;
  readonly observedAtMilliseconds: readonly number[];
  readonly retainedSampleCount: number;
  readonly sampleCount: number;
};

export type NativeProcessHostRegistration = {
  readonly treeId: string;
};

export type NativeProcessHostLaunch = {
  readonly authorization?: ProcessLaunchAuthorization;
  /**
   * Asks a Linux helper to keep the tree for `milliseconds` when this
   * connection closes, until a Node attaches again with `token`
   * (`attachNativeProcessHost`). Without it the helper ends the tree at once.
   */
  readonly lease?: ProcessHostLease;
  readonly registerPrepared: (
    prepared: NativeProcessHostPrepared,
  ) => Effect.Effect<NativeProcessHostRegistration, NodeRuntimeError>;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly targetTriple: ProcessHostTargetTriple;
};

export type NativeProcessHostProcess = {
  readonly capabilityBitmap: bigint;
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
  readonly latestSnapshot: Effect.Effect<
    NativeProcessHostObservedSnapshot | undefined
  >;
  readonly recentSnapshots: Effect.Effect<
    readonly NativeProcessHostObservedSnapshot[]
  >;
  readonly samplingDiagnostics: Effect.Effect<NativeProcessHostSamplingDiagnostics>;
  readonly standardError: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly standardInput?: ManagedProcessInput;
  readonly standardOutput: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly terminalControl?: ManagedTerminalControl;
  readonly terminate: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly treeId: string;
};

export type NativeProcessHostAdapterService = {
  readonly admissionAuthority: "adapter" | "process_resource_manager";
  readonly launch: (
    launch: NativeProcessHostLaunch,
  ) => Effect.Effect<NativeProcessHostProcess, NodeRuntimeError, Scope.Scope>;
};
