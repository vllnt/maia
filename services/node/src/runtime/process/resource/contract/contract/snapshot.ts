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
