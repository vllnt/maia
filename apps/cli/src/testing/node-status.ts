import {
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
} from "@maiaos/sdk";

export const NODE_STATUS = {
  instanceId: "instance_cli_status_01",
  lifecycle: "ready",
  method: "node.status",
  pid: 4242,
  processResources: {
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
    observations: {
      cpuTimeMilliseconds: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      fileDescriptorCount: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioReadBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioWriteBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      observedPeakRssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      processCount: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      rssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      treeCount: 0,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 0, watcherFibers: 0 },
  },
  profile: "default",
  startedAt: "2026-08-09T20:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v3",
    schemaVersion: 3,
  },
} as const;

type Resources = LocalNodeStatusResult["processResources"];
type Metric = Resources["observations"]["rssBytes"];

/** A metric both trees reported, with `warningTrees` of them over budget. */
export const measured = (
  maximumValue: number,
  warningTrees = 0,
  budget: Metric["budget"] = "declared_per_tree_limit",
): Metric => ({
  availableTrees: 2,
  budget,
  maximumValue,
  state: "available",
  unavailableTrees: 0,
  warningTrees,
});

/** A metric neither tree reported. */
export const unmeasured = (
  budget: Metric["budget"] = "declared_per_tree_limit",
): Metric => ({
  availableTrees: 0,
  budget,
  state: "unavailable",
  unavailableTrees: 2,
  warningTrees: 0,
});

/**
 * A healthy status with two active trees, decoded with the protocol schema so
 * an inconsistent count fails the test. `observations` and `resources` replace
 * the defaults.
 */
export const twoTreeStatus = (
  observations: Partial<Resources["observations"]> = {},
  resources: Partial<Resources> = {},
): LocalNodeStatusResult =>
  localNodeStatusResultSchema.parse({
    ...NODE_STATUS,
    processResources: {
      ...NODE_STATUS.processResources,
      activeTrees: 2,
      admission: {
        ...NODE_STATUS.processResources.admission,
        availableTrees: 126,
        usedTrees: 2,
      },
      observations: {
        cpuTimeMilliseconds: measured(1),
        fileDescriptorCount: measured(1, 0, "unavailable_not_declared"),
        ioReadBytes: measured(1, 0, "unavailable_not_declared"),
        ioWriteBytes: measured(1, 0, "unavailable_not_declared"),
        observedPeakRssBytes: measured(1),
        processCount: measured(1),
        rssBytes: measured(1),
        treeCount: 2,
        ...observations,
      },
      supervision: { trackedTrees: 2, watcherFibers: 2 },
      ...resources,
    },
  });
