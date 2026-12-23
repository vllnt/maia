import { localNodeStatusResultSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import type { ManagedProcessResourceSnapshot } from "../contract/index.js";

import {
  hardContainmentProcessResourceCapability,
  macosCooperativeProcessResourceCapability,
  type ProcessResourceManagerHealthInput,
  projectProcessResourceManagerHealth,
  projectProcessResourceObservations,
  unavailableProcessResourceCapability,
  unavailableProcessResourceObservations,
  unsampledProcessResourceObservations,
} from "./health.js";

const resources = (value?: number): ManagedProcessResourceSnapshot => {
  const metric = (semantic: string) =>
    value === undefined
      ? ({ reason: "not_sampled_yet", semantic, state: "unavailable" } as const)
      : ({
          semantic,
          source: "process_host",
          state: "available",
          value,
        } as const);
  return {
    cpuTimeMilliseconds: metric("cumulative_cpu_time"),
    fileDescriptorCount: metric("open_descriptor_count"),
    ioReadBytes: metric("cumulative_io_read_bytes"),
    ioWriteBytes: metric("cumulative_io_write_bytes"),
    memoryBytes: metric("aggregate_memory_bytes"),
    observedPeakRssBytes: metric("observed_peak_resident_set_bytes"),
    processCount: metric("active_process_count"),
    rssBytes: metric("resident_set_bytes"),
    wallTimeMilliseconds: metric("wall_time"),
  };
};

const healthyInput = {
  activeTrees: 0,
  admissionCapacity: 128,
  admissionUsedTrees: 0,
  admissionWarningAvailableTrees: 8,
  capability: macosCooperativeProcessResourceCapability,
  cleanupUnknownTrees: 0,
  fencedTrees: 0,
  observations: unavailableProcessResourceObservations,
  trackedTrees: 0,
  watcherFibers: 0,
} as const satisfies ProcessResourceManagerHealthInput;

describe("ProcessResourceManager health projection", () => {
  it("projects healthy cooperative capacity without claiming hard limits", () => {
    expect(projectProcessResourceManagerHealth(healthyInput)).toEqual({
      activeTrees: 0,
      admission: {
        availableTrees: 128,
        capacity: 128,
        queuedSpawns: 0,
        state: "available",
        usedTrees: 0,
      },
      capability: {
        hardLimitEnforcement: "unavailable",
        metricSampling: "host_sampled",
        mode: "macos_cooperative",
        observedPressureTermination: "disabled",
        releaseQualified: false,
        sourceCandidate: true,
      },
      cleanupUnknownTrees: 0,
      fencedTrees: 0,
      nextStep: "none",
      observations: unavailableProcessResourceObservations,
      pressure: "healthy",
      supervision: { trackedTrees: 0, watcherFibers: 0 },
    });
  });

  it("keeps unsampled observations consistent for one tracked tree", () => {
    const health = projectProcessResourceManagerHealth({
      ...healthyInput,
      activeTrees: 1,
      admissionUsedTrees: 1,
      observations: unsampledProcessResourceObservations(1),
      trackedTrees: 1,
    });
    expect(
      localNodeStatusResultSchema.safeParse({
        instanceId: "instance_health_one_tree",
        lifecycle: "ready",
        method: "node.status",
        pid: 42,
        processResources: health,
        profile: "default",
        startedAt: "2026-08-19T00:00:00.000Z",
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v14",
          schemaVersion: 14,
        },
      }).success,
    ).toBe(true);
  });

  it("escalates bounded admission headroom from warning to degraded", () => {
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        activeTrees: 120,
        admissionUsedTrees: 120,
        trackedTrees: 120,
        watcherFibers: 120,
      }),
    ).toMatchObject({
      admission: { availableTrees: 8, state: "pressured" },
      nextStep: "close_idle_terminal",
      pressure: "warning",
    });
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        activeTrees: 128,
        admissionUsedTrees: 128,
        trackedTrees: 128,
        watcherFibers: 128,
      }),
    ).toMatchObject({
      admission: { availableTrees: 0, state: "saturated" },
      nextStep: "close_idle_terminal",
      pressure: "admission_degraded",
    });
  });

  it("makes cleanup uncertainty the highest escalation and keeps automatic termination disabled", () => {
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        admissionUsedTrees: 1,
        cleanupUnknownTrees: 1,
        fencedTrees: 1,
        trackedTrees: 1,
      }),
    ).toMatchObject({
      activeTrees: 0,
      admission: { availableTrees: 127, state: "degraded", usedTrees: 1 },
      capability: { observedPressureTermination: "disabled" },
      cleanupUnknownTrees: 1,
      fencedTrees: 1,
      nextStep: "inspect_cleanup_unknown",
      pressure: "cleanup_unknown",
    });
  });

  it("reports a missing native authority without inventing admission", () => {
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        admissionCapacity: 0,
        capability: unavailableProcessResourceCapability,
      }),
    ).toMatchObject({
      admission: {
        availableTrees: 0,
        capacity: 0,
        state: "unavailable",
        usedTrees: 0,
      },
      nextStep: "verify_native_host",
      pressure: "warning",
    });
  });

  it("reports missing cgroup delegation over hard containment and cleanup state", () => {
    const health = projectProcessResourceManagerHealth({
      ...healthyInput,
      admissionUsedTrees: 1,
      capability: hardContainmentProcessResourceCapability,
      cleanupUnknownTrees: 1,
      fencedTrees: 1,
      launchBlocker: "cgroup_delegation_unavailable",
      observations: unsampledProcessResourceObservations(1),
      trackedTrees: 1,
    });
    expect(health).toMatchObject({
      admission: { availableTrees: 127, state: "unavailable", usedTrees: 1 },
      capability: unavailableProcessResourceCapability,
      cleanupUnknownTrees: 1,
      nextStep: "run_node_in_delegated_cgroup",
      pressure: "cgroup_delegation_unavailable",
    });
    expect(
      localNodeStatusResultSchema.safeParse({
        instanceId: "instance_health_undelegated",
        lifecycle: "ready",
        method: "node.status",
        pid: 42,
        processResources: health,
        profile: "default",
        startedAt: "2026-10-28T00:00:00.000Z",
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v14",
          schemaVersion: 14,
        },
      }).success,
    ).toBe(true);
  });

  it("reports a kernel below the Landlock scopes as unavailable and upgradeable", () => {
    const health = projectProcessResourceManagerHealth({
      ...healthyInput,
      capability: hardContainmentProcessResourceCapability,
      launchBlocker: "landlock_scoped_unavailable",
    });
    expect(health).toMatchObject({
      admission: { state: "unavailable" },
      capability: unavailableProcessResourceCapability,
      nextStep: "upgrade_kernel",
      pressure: "landlock_scoped_unavailable",
    });
    expect(
      localNodeStatusResultSchema.safeParse({
        instanceId: "instance_health_old_kernel",
        lifecycle: "ready",
        method: "node.status",
        pid: 42,
        processResources: health,
        profile: "default",
        startedAt: "2026-11-01T00:00:00.000Z",
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v14",
          schemaVersion: 14,
        },
      }).success,
    ).toBe(true);
    expect(
      localNodeStatusResultSchema.safeParse({
        instanceId: "instance_health_old_kernel",
        lifecycle: "ready",
        method: "node.status",
        pid: 42,
        processResources: {
          ...health,
          capability: hardContainmentProcessResourceCapability,
        },
        profile: "default",
        startedAt: "2026-11-01T00:00:00.000Z",
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v14",
          schemaVersion: 14,
        },
      }).success,
    ).toBe(false);
  });

  it("projects latest target availability and escalates declared-budget warnings without termination authority", () => {
    const observations = projectProcessResourceObservations([
      {
        limits: {
          maximumCpuTimeMilliseconds: 5,
          maximumMemoryBytes: 5,
          maximumProcessCount: 5,
          maximumWallTimeMilliseconds: 5,
        },
        snapshot: {
          target: resources(10),
        },
      },
      {
        limits: {
          maximumCpuTimeMilliseconds: 5,
          maximumMemoryBytes: 5,
          maximumProcessCount: 5,
          maximumWallTimeMilliseconds: 5,
        },
        snapshot: {
          target: resources(),
        },
      },
    ]);
    expect(observations.cpuTimeMilliseconds).toEqual({
      availableTrees: 1,
      budget: "declared_per_tree_limit",
      maximumValue: 10,
      state: "partial",
      unavailableTrees: 1,
      warningTrees: 1,
    });
    expect(observations.fileDescriptorCount).toMatchObject({
      budget: "unavailable_not_declared",
      state: "partial",
      warningTrees: 0,
    });
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        activeTrees: 2,
        admissionUsedTrees: 2,
        observations,
        trackedTrees: 2,
        watcherFibers: 2,
      }),
    ).toMatchObject({
      capability: { observedPressureTermination: "disabled" },
      nextStep: "inspect_observed_pressure",
      pressure: "observed_pressure",
    });
  });

  it("escalates missing CPU and RSS coverage instead of reporting unknown observations as healthy", () => {
    const observations = projectProcessResourceObservations([
      {
        limits: {
          maximumCpuTimeMilliseconds: 5,
          maximumMemoryBytes: 5,
          maximumProcessCount: 5,
          maximumWallTimeMilliseconds: 5,
        },
      },
    ]);
    expect(
      projectProcessResourceManagerHealth({
        ...healthyInput,
        activeTrees: 1,
        admissionUsedTrees: 1,
        observations,
        trackedTrees: 1,
        watcherFibers: 1,
      }),
    ).toMatchObject({
      nextStep: "inspect_observed_pressure",
      observations: {
        cpuTimeMilliseconds: {
          state: "unavailable",
          unavailableTrees: 1,
          warningTrees: 0,
        },
        rssBytes: {
          state: "unavailable",
          unavailableTrees: 1,
          warningTrees: 0,
        },
      },
      pressure: "observed_pressure",
    });
  });
});
