import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../errors.js";

import type {
  ManagedProcessExit,
  ManagedProcessInput,
  ManagedTerminalControl,
  ProcessCleanupOutcome,
  ProcessLaunchAuthorization,
  RegisteredProcessResourceLaunchRequest,
} from "./contract/index.js";
import type {
  ProcessHostSnapshotPayload,
  ProcessHostTargetTriple,
} from "./host-protocol-contract.js";
import type { ProcessHostSamplingMetrics } from "./host-snapshot.js";

export type NativeProcessHostPrepared = {
  readonly capabilityBitmap: bigint;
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
