import type {
  ManagedProcessSnapshot,
  ProcessResourceLimits,
  ProcessResourceManagerHealth,
  ProcessResourceObservations,
  ResourceValue,
} from "../contract/index.js";

type HealthCapability = ProcessResourceManagerHealth["capability"];

export type ProcessResourceManagerHealthInput = {
  readonly activeTrees: number;
  readonly admissionCapacity: number;
  readonly admissionUsedTrees: number;
  readonly admissionWarningAvailableTrees: number;
  readonly capability: HealthCapability;
  readonly cleanupUnknownTrees: number;
  readonly fencedTrees: number;
  /**
   * Set when the Linux helper would refuse every launch: the Node's
   * cgroup has no parent delegated to its user, or the kernel lacks the
   * Landlock scopes. It overrides the capability.
   */
  readonly launchBlocker?:
    "cgroup_delegation_unavailable" | "landlock_scoped_unavailable";
  readonly observations: ProcessResourceObservations;
  readonly trackedTrees: number;
  readonly watcherFibers: number;
};

export type ProcessResourceTreeObservation = {
  readonly limits: ProcessResourceLimits;
  readonly snapshot?: Pick<ManagedProcessSnapshot, "target">;
};

export const unavailableProcessResourceCapability = {
  hardLimitEnforcement: "unavailable",
  metricSampling: "unavailable",
  mode: "unavailable",
  observedPressureTermination: "disabled",
  releaseQualified: false,
  sourceCandidate: false,
} as const satisfies HealthCapability;

export const macosCooperativeProcessResourceCapability = {
  hardLimitEnforcement: "unavailable",
  metricSampling: "host_sampled",
  mode: "macos_cooperative",
  observedPressureTermination: "disabled",
  releaseQualified: false,
  sourceCandidate: true,
} as const satisfies HealthCapability;

/** A native host whose kernel enforces every tree limit; still not release-qualified. */
export const hardContainmentProcessResourceCapability = {
  hardLimitEnforcement: "enforced",
  metricSampling: "host_sampled",
  mode: "hard_containment",
  observedPressureTermination: "disabled",
  releaseQualified: false,
  sourceCandidate: true,
} as const satisfies HealthCapability;

type Escalation = Pick<
  ProcessResourceManagerHealth,
  "nextStep" | "pressure"
> & {
  readonly admissionState: ProcessResourceManagerHealth["admission"]["state"];
};

const launchBlockerNextStep = (
  blocker: NonNullable<ProcessResourceManagerHealthInput["launchBlocker"]>,
) =>
  blocker === "cgroup_delegation_unavailable"
    ? "run_node_in_delegated_cgroup"
    : "upgrade_kernel";

const escalationFor = (
  input: ProcessResourceManagerHealthInput,
  availableTrees: number,
): Escalation => {
  if (input.launchBlocker !== undefined) {
    return {
      admissionState: "unavailable",
      nextStep: launchBlockerNextStep(input.launchBlocker),
      pressure: input.launchBlocker,
    };
  }
  if (input.capability.mode === "unavailable") {
    return {
      admissionState: "unavailable",
      nextStep: "verify_native_host",
      pressure: "warning",
    };
  }
  return (
    cleanupEscalation(input) ??
    observedPressureEscalation(input, availableTrees) ??
    admissionEscalation(input, availableTrees)
  );
};

const cleanupEscalation = (
  input: ProcessResourceManagerHealthInput,
): Escalation | undefined => {
  if (input.cleanupUnknownTrees > 0 || input.fencedTrees > 0) {
    return {
      admissionState: "degraded",
      nextStep: "inspect_cleanup_unknown",
      pressure: "cleanup_unknown",
    };
  }
  return;
};

const hasDeclaredBudgetObservationPressure = (
  input: ProcessResourceManagerHealthInput,
): boolean =>
  [
    input.observations.cpuTimeMilliseconds,
    input.observations.observedPeakRssBytes,
    input.observations.processCount,
    input.observations.rssBytes,
  ].some(
    ({ unavailableTrees, warningTrees }) =>
      unavailableTrees > 0 || warningTrees > 0,
  );

const admissionStateFor = (
  input: ProcessResourceManagerHealthInput,
  availableTrees: number,
): Escalation["admissionState"] => {
  if (availableTrees === 0) return "saturated";
  return availableTrees <= input.admissionWarningAvailableTrees
    ? "pressured"
    : "available";
};

const observedPressureEscalation = (
  input: ProcessResourceManagerHealthInput,
  availableTrees: number,
): Escalation | undefined =>
  hasDeclaredBudgetObservationPressure(input)
    ? {
        admissionState: admissionStateFor(input, availableTrees),
        nextStep: "inspect_observed_pressure",
        pressure: "observed_pressure",
      }
    : undefined;

const admissionEscalation = (
  input: ProcessResourceManagerHealthInput,
  availableTrees: number,
): Escalation => {
  if (availableTrees === 0) {
    return {
      admissionState: "saturated",
      nextStep: "close_idle_terminal",
      pressure: "admission_degraded",
    };
  }
  if (availableTrees <= input.admissionWarningAvailableTrees) {
    return {
      admissionState: "pressured",
      nextStep: "close_idle_terminal",
      pressure: "warning",
    };
  }
  return {
    admissionState: "available",
    nextStep: "none",
    pressure: "healthy",
  };
};

type MetricProjection = {
  readonly budget: ProcessResourceManagerHealth["observations"]["cpuTimeMilliseconds"]["budget"];
  readonly limit?: (limits: ProcessResourceLimits) => number;
  readonly value: (
    snapshot: Pick<ManagedProcessSnapshot, "target">,
  ) => ResourceValue<number>;
};

type AvailableMetric = {
  readonly limit?: number;
  readonly value: number;
};

const availableMetrics = (
  trees: readonly ProcessResourceTreeObservation[],
  projection: MetricProjection,
): readonly AvailableMetric[] =>
  trees.flatMap((tree) => {
    const metric =
      tree.snapshot === undefined ? undefined : projection.value(tree.snapshot);
    return metric?.state === "available"
      ? [{ limit: projection.limit?.(tree.limits), value: metric.value }]
      : [];
  });

const observationState = (
  availableTrees: number,
  unavailableTrees: number,
): ProcessResourceManagerHealth["observations"]["cpuTimeMilliseconds"]["state"] => {
  if (availableTrees === 0) return "unavailable";
  return unavailableTrees === 0 ? "available" : "partial";
};

const projectObservedMetric = (
  trees: readonly ProcessResourceTreeObservation[],
  projection: MetricProjection,
): ProcessResourceManagerHealth["observations"]["cpuTimeMilliseconds"] => {
  const available = availableMetrics(trees, projection);
  const availableTrees = available.length;
  const unavailableTrees = trees.length - availableTrees;
  return {
    availableTrees,
    budget: projection.budget,
    ...(availableTrees === 0
      ? {}
      : {
          maximumValue: Math.max(...available.map(({ value }) => value)),
        }),
    state: observationState(availableTrees, unavailableTrees),
    unavailableTrees,
    warningTrees: available.filter(
      ({ limit, value }) => limit !== undefined && value >= limit,
    ).length,
  };
};

const observationProjections = {
  cpuTimeMilliseconds: {
    budget: "declared_per_tree_limit",
    limit: (limits: ProcessResourceLimits) => limits.maximumCpuTimeMilliseconds,
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.cpuTimeMilliseconds,
  },
  fileDescriptorCount: {
    budget: "unavailable_not_declared",
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.fileDescriptorCount,
  },
  ioReadBytes: {
    budget: "unavailable_not_declared",
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.ioReadBytes,
  },
  ioWriteBytes: {
    budget: "unavailable_not_declared",
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.ioWriteBytes,
  },
  observedPeakRssBytes: {
    budget: "declared_per_tree_limit",
    limit: (limits: ProcessResourceLimits) => limits.maximumMemoryBytes,
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.observedPeakRssBytes,
  },
  processCount: {
    budget: "declared_per_tree_limit",
    limit: (limits: ProcessResourceLimits) => limits.maximumProcessCount,
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.processCount,
  },
  rssBytes: {
    budget: "declared_per_tree_limit",
    limit: (limits: ProcessResourceLimits) => limits.maximumMemoryBytes,
    value: (snapshot: Pick<ManagedProcessSnapshot, "target">) =>
      snapshot.target.rssBytes,
  },
} as const satisfies Record<
  Exclude<keyof ProcessResourceObservations, "treeCount">,
  MetricProjection
>;

export const projectProcessResourceObservations = (
  trees: readonly ProcessResourceTreeObservation[],
): ProcessResourceObservations => {
  const project = (projection: MetricProjection) =>
    projectObservedMetric(trees, projection);
  return {
    cpuTimeMilliseconds: project(observationProjections.cpuTimeMilliseconds),
    fileDescriptorCount: project(observationProjections.fileDescriptorCount),
    ioReadBytes: project(observationProjections.ioReadBytes),
    ioWriteBytes: project(observationProjections.ioWriteBytes),
    observedPeakRssBytes: project(observationProjections.observedPeakRssBytes),
    processCount: project(observationProjections.processCount),
    rssBytes: project(observationProjections.rssBytes),
    treeCount: trees.length,
  };
};

export const unavailableProcessResourceObservations =
  projectProcessResourceObservations([]);

const unsampledTreeObservation = {
  limits: {
    maximumCpuTimeMilliseconds: 0,
    maximumMemoryBytes: 0,
    maximumProcessCount: 0,
    maximumWallTimeMilliseconds: 0,
  },
} as const satisfies ProcessResourceTreeObservation;

export const unsampledProcessResourceObservations = (
  treeCount: number,
): ProcessResourceObservations =>
  projectProcessResourceObservations(
    Array.from({ length: treeCount }, () => unsampledTreeObservation),
  );

/**
 * Compact operator projection. Cooperative metrics remain observations:
 * this policy never turns sampled CPU, memory, process, FD, or I/O values into
 * automatic termination authority.
 */
export const projectProcessResourceManagerHealth = (
  input: ProcessResourceManagerHealthInput,
): ProcessResourceManagerHealth => {
  const availableTrees = input.admissionCapacity - input.admissionUsedTrees;
  const escalation = escalationFor(input, availableTrees);
  return {
    activeTrees: input.activeTrees,
    admission: {
      availableTrees,
      capacity: input.admissionCapacity,
      queuedSpawns: 0,
      state: escalation.admissionState,
      usedTrees: input.admissionUsedTrees,
    },
    capability:
      input.launchBlocker === undefined
        ? input.capability
        : unavailableProcessResourceCapability,
    cleanupUnknownTrees: input.cleanupUnknownTrees,
    fencedTrees: input.fencedTrees,
    nextStep: escalation.nextStep,
    observations: input.observations,
    pressure: escalation.pressure,
    supervision: {
      trackedTrees: input.trackedTrees,
      watcherFibers: input.watcherFibers,
    },
  };
};

export const unavailableProcessResourceManagerHealth =
  projectProcessResourceManagerHealth({
    activeTrees: 0,
    admissionCapacity: 0,
    admissionUsedTrees: 0,
    admissionWarningAvailableTrees: 0,
    capability: unavailableProcessResourceCapability,
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    observations: unavailableProcessResourceObservations,
    trackedTrees: 0,
    watcherFibers: 0,
  });
