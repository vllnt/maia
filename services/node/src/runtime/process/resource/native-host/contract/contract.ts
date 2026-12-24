import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../../../errors/index.js";
import type {
  ManagedProcessExit,
  ManagedProcessInput,
  ManagedTerminalControl,
  ProcessCleanupOutcome,
  ProcessLaunchAuthorization,
  ProcessTreeContainment,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type {
  ProcessHostLease,
  ProcessHostSamplingMetrics,
  ProcessHostSnapshotPayload,
  ProcessHostTargetTriple,
} from "../protocol/index.js";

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
  /**
   * The cgroup a Linux helper joins before the Node sends it a frame, so that
   * the service manager that ends the Node's cgroup leaves the helper running
   * (`HelperPlacement`). A launch whose helper cannot join fails closed.
   * Without it the helper stays in the cgroup it started in.
   */
  readonly placement?: string;
  readonly registerPrepared: (
    prepared: NativeProcessHostPrepared,
  ) => Effect.Effect<NativeProcessHostRegistration, NodeRuntimeError>;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly targetTriple: ProcessHostTargetTriple;
};

/**
 * What a Node that starts after a crash needs to take back a helper that kept
 * its tree under a lease: the lease secret, the launch nonce, the answers the
 * helper gave while it launched, and the launch request. The request's
 * `interactiveTerminal.nativeOperationSequence` is the last Terminal operation
 * the helper acknowledged.
 */
export type NativeProcessHostAdoption = {
  readonly nonce: Uint8Array;
  readonly prepared: NativeProcessHostPrepared;
  readonly registerPrepared: NativeProcessHostLaunch["registerPrepared"];
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly token: ProcessHostLease["token"];
};

/**
 * What a launch that granted a lease leaves with its Node: the launch nonce a
 * later Node needs to adopt the tree, and `keep`, which lets the helper keep
 * the tree when the scope that holds the process ends.
 */
export type NativeProcessHostLeaseHandle = {
  readonly keep: Effect.Effect<void>;
  readonly nonce: Uint8Array;
};

export type NativeProcessHostProcess = {
  readonly capabilityBitmap: bigint;
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
  readonly latestSnapshot: Effect.Effect<
    NativeProcessHostObservedSnapshot | undefined
  >;
  /** Present when the launch granted the helper a lease. */
  readonly lease?: NativeProcessHostLeaseHandle;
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

/**
 * The Terminal of a helper that kept its tree. `earlierOutputBytes` adds the
 * bytes of both streams the helper wrote to earlier connections, as its
 * ATTACHED answer says; this connection's output comes after them. When the
 * helper kept a replay tail, `firstFrameIndex` is the index of the first frame
 * it replays, and this connection's output starts with that tail.
 */
export type NativeProcessHostAdoptedProcess = NativeProcessHostProcess & {
  readonly earlierOutputBytes: bigint;
  readonly firstFrameIndex?: bigint;
};

export type NativeProcessHostAdapterService = {
  readonly admissionAuthority: "adapter" | "process_resource_manager";
  /**
   * Takes back the Terminal of a Linux helper that kept its tree after its
   * Node went away. It fails with `transport_failed` and registers nothing
   * when no helper answers, its lease ended or it refuses the token.
   */
  readonly adopt: (
    adoption: NativeProcessHostAdoption,
  ) => Effect.Effect<
    NativeProcessHostAdoptedProcess,
    NodeRuntimeError,
    Scope.Scope
  >;
  readonly launch: (
    launch: NativeProcessHostLaunch,
  ) => Effect.Effect<NativeProcessHostProcess, NodeRuntimeError, Scope.Scope>;
};
