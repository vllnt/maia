import type { EXECUTOR_IDS } from "@maiaos/protocol";
import type { Effect, Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import type {
  InvocationAttachmentLaunchAuthorization,
  ResolvedManagedPiWorkerArtifact,
  ResolvedSkillsPackage,
} from "../launch/index.js";

export type ProcessOwnerKind =
  | "antigravity-session"
  | "claude-code-login"
  | "claude-code-session"
  | "codex-probe"
  | "codex-session"
  | "execution-command"
  | "git-inspection"
  | "grok-cli-session"
  | "interactive-terminal"
  | "maia-agent-session"
  | "pi-managed-session"
  | "pi-rpc-probe"
  | "pi-rpc-session"
  | "pi-session"
  | "secret-store"
  | "skills-listing";

export type ProcessResourceOwner = {
  readonly commandId?: string;
  readonly kind: ProcessOwnerKind;
  readonly sessionId?: string;
  readonly taskId?: string;
  readonly terminalId?: string;
  readonly workspaceId?: string;
};

export type ResourceUnavailableReason =
  | "cleanup_unknown"
  | "host_data_invalid"
  | "host_data_limit"
  | "not_exposed"
  | "not_sampled_yet"
  | "permission_denied"
  | "platform_unsupported"
  | "process_churn"
  | "process_exited_before_sample"
  | "sampler_deadline"
  | "sampler_handle_close_failed"
  | "sampler_output_invalid"
  | "sampler_output_limit";

export type ProcessResourceSource =
  | "darwin_descendant_snapshot"
  | "darwin_process_group"
  | "linux_cgroup"
  | "process_host"
  | "procfs"
  | "ps"
  | "windows_job";

export type ResourceValue<TValue> =
  | {
      readonly reason: ResourceUnavailableReason;
      readonly semantic: string;
      readonly state: "unavailable";
    }
  | {
      readonly semantic: string;
      readonly source: ProcessResourceSource;
      readonly state: "available";
      readonly value: TValue;
    };

export type ProcessContainmentTier =
  | "cooperative_multi_pgid"
  | "cooperative_pi_rpc_conversation"
  | "hard_containment"
  | "local_user_interactive_terminal"
  | "vouched_runtime";

export type ProcessCapabilityAvailability =
  | {
      readonly enforcement: "cooperative" | "hard" | "observed";
      readonly semantic: string;
      readonly source: ProcessResourceSource;
      readonly state: "available";
    }
  | {
      readonly reason: ResourceUnavailableReason;
      readonly semantic: string;
      readonly state: "unavailable";
    };

export type ProcessResourceCapability = {
  readonly limits: {
    readonly cpuTime: ProcessCapabilityAvailability;
    readonly memory: ProcessCapabilityAvailability;
    readonly processCount: ProcessCapabilityAvailability;
    readonly wallTime: ProcessCapabilityAvailability;
  };
  readonly metrics: {
    readonly cpuTime: ProcessCapabilityAvailability;
    readonly fileDescriptorCount: ProcessCapabilityAvailability;
    readonly ioRead: ProcessCapabilityAvailability;
    readonly ioWrite: ProcessCapabilityAvailability;
    readonly memory: ProcessCapabilityAvailability;
    readonly observedPeakRss: ProcessCapabilityAvailability;
    readonly processCount: ProcessCapabilityAvailability;
    readonly rss: ProcessCapabilityAvailability;
    readonly wallTime: ProcessCapabilityAvailability;
  };
  readonly survivorCleanup: ProcessCapabilityAvailability;
  readonly tier: ProcessContainmentTier;
};

export type ManagedProcessExit =
  | {
      readonly code: null | number;
      readonly signal: null | string;
      readonly state: "exited";
    }
  | {
      readonly hostFailure?: {
        readonly code:
          | "internal"
          | "limit_unavailable"
          | "outcome_unknown"
          | "path_invalid"
          | "platform_unsupported"
          | "protocol_invalid"
          | "resource_exhausted";
        readonly diagnostic: string;
        readonly phase: "cleanup" | "launch" | "prepare" | "protocol" | "run";
      };
      readonly reason: "host_failed" | "host_protocol_failed";
      readonly state: "failed";
    };

export type ProcessCleanupOutcome =
  | {
      readonly proof:
        | "cooperative_group_complete"
        | "cooperative_known_descendants_absent"
        | "linux_cgroup_empty"
        | "windows_job_empty";
      readonly state: "clean";
    }
  | {
      readonly reason: ResourceUnavailableReason;
      readonly state: "unknown";
    };

export type ProcessTreeSnapshot = {
  readonly capability: ProcessResourceCapability;
  readonly cleanup:
    | {
        readonly reason: ProcessTerminationReason;
        readonly state: "cleanup_unknown";
      }
    | {
        readonly reason: ProcessTerminationReason;
        readonly state: "terminated" | "terminating";
      }
    | { readonly state: "active" };
  readonly cpuTimeMilliseconds: ResourceValue<number>;
  readonly exit: ManagedProcessExit | { readonly state: "running" };
  readonly fileDescriptorCount: ResourceValue<number>;
  readonly ioReadBytes: ResourceValue<number>;
  readonly ioWriteBytes: ResourceValue<number>;
  readonly memoryBytes: ResourceValue<number>;
  readonly observedAt: string;
  readonly observedPeakRssBytes: ResourceValue<number>;
  readonly processCount: ResourceValue<number>;
  readonly rssBytes: ResourceValue<number>;
  readonly treeId: string;
  readonly wallTimeMilliseconds: number;
};

export type ManagedProcessResourceSnapshot = {
  readonly cpuTimeMilliseconds: ResourceValue<number>;
  readonly fileDescriptorCount: ResourceValue<number>;
  readonly ioReadBytes: ResourceValue<number>;
  readonly ioWriteBytes: ResourceValue<number>;
  readonly memoryBytes: ResourceValue<number>;
  readonly observedPeakRssBytes: ResourceValue<number>;
  readonly processCount: ResourceValue<number>;
  readonly rssBytes: ResourceValue<number>;
  readonly wallTimeMilliseconds: ResourceValue<number>;
};

export type ManagedProcessSamplingDiagnostics = {
  readonly host: Pick<
    ManagedProcessResourceSnapshot,
    "cpuTimeMilliseconds" | "fileDescriptorCount" | "observedPeakRssBytes"
  >;
  /** Bounded raw arrival times for external jitter aggregation. */
  readonly observedAtMilliseconds: readonly number[];
  readonly retainedSampleCount: number;
  readonly sampleCount: number;
};

export type ProcessResourceObservedMetric = {
  readonly availableTrees: number;
  readonly budget: "declared_per_tree_limit" | "unavailable_not_declared";
  /** Largest latest value across tracked trees, never a fabricated zero. */
  readonly maximumValue?: number;
  readonly state: "available" | "partial" | "unavailable";
  readonly unavailableTrees: number;
  /** Observations at or above their declared per-tree limit. */
  readonly warningTrees: number;
};

export type ProcessResourceObservations = {
  readonly cpuTimeMilliseconds: ProcessResourceObservedMetric;
  readonly fileDescriptorCount: ProcessResourceObservedMetric;
  readonly ioReadBytes: ProcessResourceObservedMetric;
  readonly ioWriteBytes: ProcessResourceObservedMetric;
  readonly observedPeakRssBytes: ProcessResourceObservedMetric;
  readonly processCount: ProcessResourceObservedMetric;
  readonly rssBytes: ProcessResourceObservedMetric;
  readonly treeCount: number;
};

export type ProcessResourceManagerHealth = {
  readonly activeTrees: number;
  readonly admission: {
    readonly availableTrees: number;
    readonly capacity: number;
    /** Admission is immediate and non-queuing. */
    readonly queuedSpawns: 0;
    readonly state:
      "available" | "degraded" | "pressured" | "saturated" | "unavailable";
    readonly usedTrees: number;
  };
  readonly capability:
    | {
        readonly hardLimitEnforcement: "enforced";
        readonly metricSampling: "host_sampled";
        readonly mode: "hard_containment";
        readonly observedPressureTermination: "disabled";
        readonly releaseQualified: false;
        readonly sourceCandidate: true;
      }
    | {
        readonly hardLimitEnforcement: "unavailable";
        readonly metricSampling: "host_sampled";
        readonly mode: "macos_cooperative";
        readonly observedPressureTermination: "disabled";
        readonly releaseQualified: false;
        readonly sourceCandidate: true;
      }
    | {
        readonly hardLimitEnforcement: "unavailable";
        readonly metricSampling: "unavailable";
        readonly mode: "unavailable";
        readonly observedPressureTermination: "disabled";
        readonly releaseQualified: false;
        readonly sourceCandidate: false;
      };
  readonly cleanupUnknownTrees: number;
  readonly fencedTrees: number;
  readonly nextStep:
    | "close_idle_terminal"
    | "inspect_cleanup_unknown"
    | "inspect_observed_pressure"
    | "none"
    | "run_node_in_delegated_cgroup"
    | "upgrade_kernel"
    | "verify_native_host";
  readonly observations: ProcessResourceObservations;
  readonly pressure:
    | "admission_degraded"
    | "cgroup_delegation_unavailable"
    | "cleanup_unknown"
    | "healthy"
    | "landlock_scoped_unavailable"
    | "observed_pressure"
    | "warning";
  readonly supervision: {
    readonly trackedTrees: number;
    readonly watcherFibers: number;
  };
};

/**
 * Neutral native-host view. Helper and target usage stay distinct so a helper
 * excluded by the target's kernel container cannot disappear from accounting.
 */
export type ManagedProcessSnapshot = {
  readonly capability: ProcessResourceCapability;
  readonly cleanup: ProcessTreeSnapshot["cleanup"];
  readonly exit: ManagedProcessExit | { readonly state: "running" };
  readonly host: ManagedProcessResourceSnapshot;
  readonly observedAt: string;
  readonly target: ManagedProcessResourceSnapshot;
  readonly treeId: string;
};

export type ProcessResourceLimits = {
  readonly maximumCpuTimeMilliseconds: number;
  readonly maximumMemoryBytes: number;
  readonly maximumProcessCount: number;
  readonly maximumWallTimeMilliseconds: number;
};

export type ProcessStreamLimits = {
  readonly maximumDataChunkBytes: number;
  readonly maximumPendingInputBytes: number;
  readonly maximumPendingOutputBytes: number;
};

export type ProcessVouchTargetExpectation = {
  readonly adapter:
    | "codex"
    | "git"
    | "terminal"
    | typeof EXECUTOR_IDS.antigravity
    | typeof EXECUTOR_IDS.claudeCode
    | typeof EXECUTOR_IDS.grokCli
    | typeof EXECUTOR_IDS.maiaAgent
    | typeof EXECUTOR_IDS.pi;
  readonly adapterVersion: string;
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
  readonly sandboxPolicyRevision: string;
  readonly sha256: string;
  readonly vouchPolicyRevision: string;
};

/**
 * Where a process host keeps one tree, recorded with its launch permit before
 * START, so a Node that restarts after a crash can check that the tree ended.
 *
 * - `darwin_process_group`: the macOS host leads its own process group and
 *   spawns its target into it. The group exists while any member lives, and
 *   the kernel never hands a live group's ID to a new process, so an empty
 *   group shows the host and every member that stayed in it ended. A host
 *   whose Node died stays in the group until no member it tracked lives, so
 *   an empty group also means the host saw no tracked survivor; a
 *   descendant it never tracked and that left the group is not covered.
 * - `linux_cgroup_parent`: the Linux host creates each tree's cgroup
 *   (`maia-tree-*`) beside its own; a cgroup reports `populated 0` once no
 *   process in it or below it lives, whatever process group it joined.
 * - `linux_process_group`: the cooperative Linux manager starts its target
 *   as the leader of a new process group and records the leader's start
 *   (clock ticks since boot) and the boot it ran in. An empty group, another
 *   boot, or a different process under the leader's ID shows the tree ended:
 *   the kernel never hands a live group's ID to a new process. As with the
 *   macOS group, a descendant that left the group is not covered.
 */
export type ProcessTreeContainment =
  | {
      /**
       * The Windows host's job object kills every process in it when its last
       * handle closes; the host verifies kill-on-close and no breakaway.
       */
      readonly kind: "windows_job";
    }
  | {
      /** `/proc/sys/kernel/random/boot_id` when the leader started. */
      readonly bootId: string;
      readonly kind: "linux_process_group";
      /** The leader's process ID, which is the group's ID. */
      readonly processGroupId: number;
      /** Field 22 of the leader's `/proc/PID/stat`. */
      readonly startTicks: number;
    }
  | {
      readonly kind: "darwin_process_group";
      readonly processGroupId: number;
    }
  | {
      readonly kind: "linux_cgroup_parent";
      /** The parent's path inside cgroupfs, as /proc/PID/cgroup reports it. */
      readonly path: string;
    };

/** Launch authority for one vouched vendor CLI binary (Codex, Claude Code). */
export type VendorLaunchAuthorization = {
  readonly authorizationRevision: string;
  readonly fenceId: string;
  readonly onLaunchFailed: (
    reason: "cleanup_unknown" | "failed",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Records `started`, with where the host keeps the tree when it says. */
  readonly onPreparedToStart: (
    processTreeId: string,
    containment?: ProcessTreeContainment,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onTreeSettled: (
    reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly permitId: string;
  readonly policy: {
    readonly adapterVersion: string;
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
  readonly vouchTarget: ProcessVouchTargetExpectation;
};

export type CodexLaunchAuthorization = VendorLaunchAuthorization;

export type PiRpcLaunchArtifactIdentity = {
  readonly entryPath: string;
  readonly entrySha256: string;
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly interpreterVersion: string;
  readonly packageClosureSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
};

export type PiRpcNativeSessionIdentity = {
  readonly activation:
    | { readonly kind: "fresh"; readonly sessionFile?: string }
    | { readonly kind: "resume"; readonly sessionFile: string };
  readonly directory: string;
  readonly id: string;
};

export type PiRpcLaunchAuthorization = {
  readonly artifact: PiRpcLaunchArtifactIdentity;
  readonly authorizationRevision: string;
  readonly fenceId: string;
  /** Exact manager-normalized request bound by the single-dispatch permit. */
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "pi-rpc-probe" | "pi-rpc-session";
      readonly sessionId: string;
    };
  };
  readonly nativeSession: PiRpcNativeSessionIdentity;
  readonly onLaunchFailed: (
    reason: "cleanup_unknown" | "failed",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Durable authorization and the full composite identity revalidate here. */
  readonly onPreparedToStart: (
    processTreeId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onTreeSettled: (
    reason: "cleanup_unknown" | "completed" | "failed" | "revoked_after_start",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly permitId: string;
  readonly policy: {
    readonly adapterVersion: string;
    readonly conversationPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
};

export type ManagedPiLaunchAuthorization = {
  readonly artifact: ResolvedManagedPiWorkerArtifact;
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "pi-managed-session";
      readonly sessionId: string;
      readonly workspaceId: string;
    };
  };
};

/** The one listing of the bundled Skills CLI, bound to the package it may run. */
export type SkillsLaunchAuthorization = {
  readonly artifact: ResolvedSkillsPackage;
  readonly launchRequest: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceOwner & {
      readonly commandId: string;
      readonly kind: "skills-listing";
    };
  };
};
export type ProcessLaunchAuthorization = {
  readonly antigravity?: VendorLaunchAuthorization;
  readonly claudeCode?: VendorLaunchAuthorization;
  readonly codex?: CodexLaunchAuthorization;
  readonly grokCli?: VendorLaunchAuthorization;
  readonly invocationAttachment?: InvocationAttachmentLaunchAuthorization;
  readonly maiaAgent?: VendorLaunchAuthorization;
  readonly managedPi?: ManagedPiLaunchAuthorization;
  readonly pi?: VendorLaunchAuthorization;
  readonly piRpc?: PiRpcLaunchAuthorization;
  readonly skills?: SkillsLaunchAuthorization;
};

export type ProcessTerminationReason =
  | "authorization_revoked"
  | "cpu_time_limit"
  | "host_failure"
  | "leader_exited"
  | "manager_scope_closed"
  | "manual"
  | "memory_limit"
  | "process_count_limit"
  | "sampling_unavailable"
  | "wall_time_limit";

export type ProcessResourceLaunchRequest = {
  readonly arguments_: readonly string[];
  /**
   * The macOS Seatbelt profile an ACP tree runs under, with the paths it
   * names as parameters, never as profile text. The macOS helper applies it
   * to itself before it spawns the tree, or fails the launch.
   */
  readonly darwinSeatbelt?: {
    readonly parameters: Readonly<Record<string, string>>;
    readonly profile: string;
  };
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly executable: string;
  /**
   * A coding Claude Code tree runs Claude's own filesystem sandbox, and a
   * Project command run by bubblewrap runs bubblewrap's; Landlock filesystem
   * rules would break both. The Linux helper honors it for the approved
   * Claude binary and the vouched bubblewrap alone. Codex trees always run
   * theirs.
   */
  readonly filesystem?: "vendor-sandbox";
  readonly interactiveTerminal?: {
    readonly columns: number;
    readonly generation: number;
    readonly nativeOperationSequence: number;
    readonly rows: number;
    readonly terminalId: string;
  };
  readonly limits: ProcessResourceLimits;
  readonly owner: ProcessResourceOwner;
  /**
   * Absolute paths a reading Claude Code worker tree must not read (the
   * profile runtime directory and the Maia auth file). The Linux helper
   * denies them with Landlock; on macOS an ACP tree's Seatbelt profile
   * carries them, and other trees have no such denial. Codex trees
   * and coding Claude Code trees carry them in their vendor's own settings
   * instead.
   */
  readonly readDenials?: readonly string[];
  readonly repositoryAuthority?: {
    readonly gitCommonDevice: string;
    readonly gitCommonDirectory: string;
    readonly gitCommonInode: string;
    readonly rootDevice: string;
    readonly rootInode: string;
    readonly rootPath: string;
  };
  readonly standardInput: "ignore" | "pipe";
  readonly streamLimits: ProcessStreamLimits;
  readonly workingDirectory: string;
};

/**
 * Manager-selected launch state. This type is not accepted by the manager's
 * caller-facing spawn operation; trusted manager policy constructs it.
 */
export type RegisteredProcessResourceLaunchRequest =
  ProcessResourceLaunchRequest & {
    readonly selectedTier: ProcessContainmentTier;
  };

export type ManagedProcessInput = {
  readonly close: Effect.Effect<void, NodeRuntimeError>;
  /** Takes bytes of any length; another write never lands between them. */
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, NodeRuntimeError>;
};

export type ManagedTerminalIdentity = {
  readonly generation: number;
  readonly nativeOperationSequence: number;
  readonly terminalId: string;
};

export type ManagedTerminalCloseAcknowledgement = ManagedTerminalIdentity & {
  readonly cleanup: ProcessCleanupOutcome;
  readonly operation: "close";
};

export type ManagedTerminalResizeAcknowledgement = ManagedTerminalIdentity & {
  readonly columns: number;
  readonly operation: "resize";
  readonly rows: number;
};

export type ManagedTerminalSignalAcknowledgement = ManagedTerminalIdentity & {
  readonly operation: "signal";
  readonly signal: "hangup" | "interrupt" | "terminate";
};

export type ManagedTerminalWriteAcknowledgement = ManagedTerminalIdentity & {
  readonly acceptedBytes: number;
  readonly byteLength: number;
  readonly inputId: string;
  readonly inputSequence: number;
  readonly operation: "write";
  readonly sha256: string;
};

export type ManagedTerminalControl = {
  readonly close: (
    identity: ManagedTerminalIdentity,
  ) => Effect.Effect<ManagedTerminalCloseAcknowledgement, NodeRuntimeError>;
  readonly resize: (
    input: ManagedTerminalIdentity & {
      readonly columns: number;
      readonly rows: number;
    },
  ) => Effect.Effect<ManagedTerminalResizeAcknowledgement, NodeRuntimeError>;
  readonly signal: (
    input: ManagedTerminalIdentity & {
      readonly signal: "hangup" | "interrupt" | "terminate";
    },
  ) => Effect.Effect<ManagedTerminalSignalAcknowledgement, NodeRuntimeError>;
  readonly write: (
    input: ManagedTerminalIdentity & {
      readonly bytes: Uint8Array;
      readonly inputId: string;
      readonly inputSequence: number;
      readonly sha256: string;
    },
  ) => Effect.Effect<ManagedTerminalWriteAcknowledgement, NodeRuntimeError>;
};

type ManagedProcessBase = {
  readonly capability: ProcessResourceCapability;
  readonly exit: Effect.Effect<ManagedProcessExit, NodeRuntimeError>;
  readonly latestSnapshot: Effect.Effect<ManagedProcessSnapshot>;
  readonly recentSnapshots: Effect.Effect<readonly ManagedProcessSnapshot[]>;
  readonly samplingDiagnostics: Effect.Effect<ManagedProcessSamplingDiagnostics>;
  readonly standardError: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly standardOutput: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly treeId: string;
};

export type ManagedOrdinaryProcess = ManagedProcessBase & {
  readonly control: "process";
  readonly standardInput?: ManagedProcessInput;
  readonly terminalControl?: never;
  readonly terminate: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
};

/**
 * What a Node that starts later needs, with the launch request, to take back
 * the Terminal of a helper that kept its tree under a lease. `token` is a
 * secret: store it owner-private and never in a log, receipt or event.
 */
export type ManagedTerminalAdoption = {
  readonly capabilityBitmap: bigint;
  readonly nonce: Uint8Array;
  readonly selectedTier: ProcessContainmentTier;
  readonly targetTriple: string;
  readonly token: Uint8Array;
};

/**
 * The lease of a Terminal. `keep` lets the helper keep the tree when the scope
 * that holds the Terminal ends; without it, that scope ends the tree.
 */
export type ManagedTerminalLease = {
  readonly adoption: ManagedTerminalAdoption;
  readonly keep: Effect.Effect<void>;
};

export type ManagedInteractiveTerminalProcess = ManagedProcessBase & {
  /** The helper's cleanup proof, which follows the exit once the tree empties. */
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly control: "interactive-terminal";
  /** Present when the helper keeps the tree under a lease when its Node goes away. */
  readonly lease?: ManagedTerminalLease;
  readonly standardInput?: never;
  readonly terminalControl: ManagedTerminalControl;
  readonly terminate?: never;
};

/**
 * A Terminal taken back from a helper that kept its tree. `earlierOutputBytes`
 * counts the output bytes, of both streams, the helper had sent to earlier Node
 * connections when this Node attached. Whoever numbers the output starts above
 * that count: each number an earlier Node issued took at least one of the bytes.
 * When the helper replays a tail of that output, `firstFrameIndex` names its
 * first frame: the launching Node numbered each output chunk by its frame, so
 * the replayed chunks take the numbers it issued, from this one.
 */
export type ManagedAdoptedTerminalProcess =
  ManagedInteractiveTerminalProcess & {
    readonly earlierOutputBytes: bigint;
    readonly firstFrameIndex?: bigint;
  };

export type ManagedProcess =
  ManagedInteractiveTerminalProcess | ManagedOrdinaryProcess;

export type ProcessResourceManagerService = {
  readonly activeCount: Effect.Effect<number>;
  readonly health: Effect.Effect<ProcessResourceManagerHealth>;
  readonly refresh: Effect.Effect<void, NodeRuntimeError>;
  readonly spawn: (
    request: ProcessResourceLaunchRequest,
  ) => Effect.Effect<ManagedProcess, NodeRuntimeError, Scope.Scope>;
};
