import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

export const INSTANCE_ID = "fixture_node_api_instance";
export const STARTED_AT = "2026-08-09T00:00:00.000Z";

export const PROCESS_RESOURCES = {
  activeTrees: 0,
  admission: {
    availableTrees: 128,
    capacity: 128,
    queuedSpawns: 0,
    state: "available" as const,
    usedTrees: 0,
  },
  capability: {
    hardLimitEnforcement: "unavailable" as const,
    metricSampling: "host_sampled" as const,
    mode: "macos_cooperative" as const,
    observedPressureTermination: "disabled" as const,
    releaseQualified: false,
    sourceCandidate: true,
  },
  cleanupUnknownTrees: 0,
  fencedTrees: 0,
  nextStep: "none" as const,
  observations: {
    cpuTimeMilliseconds: {
      availableTrees: 0,
      budget: "declared_per_tree_limit" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    fileDescriptorCount: {
      availableTrees: 0,
      budget: "unavailable_not_declared" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    ioReadBytes: {
      availableTrees: 0,
      budget: "unavailable_not_declared" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    ioWriteBytes: {
      availableTrees: 0,
      budget: "unavailable_not_declared" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    observedPeakRssBytes: {
      availableTrees: 0,
      budget: "declared_per_tree_limit" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    processCount: {
      availableTrees: 0,
      budget: "declared_per_tree_limit" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    rssBytes: {
      availableTrees: 0,
      budget: "declared_per_tree_limit" as const,
      state: "unavailable" as const,
      unavailableTrees: 0,
      warningTrees: 0,
    },
    treeCount: 0,
  },
  pressure: "healthy" as const,
  supervision: { trackedTrees: 0, watcherFibers: 0 },
};

const hostHealth = {
  loadPerCpu: 0.5,
  memoryAvailablePercent: 13,
  observedAt: STARTED_AT,
  pressure: { level: "busy", resources: ["memory"] },
};

export const statusResponse = (correlationId: string, detailed = false) => ({
  correlationId,
  kind: "response" as const,
  messageId: "fixture_node_api_response",
  payload: {
    ok: true as const,
    result: {
      ...(detailed ? { hostHealth } : {}),
      instanceId: INSTANCE_ID,
      lifecycle: "ready" as const,
      method: "node.status" as const,
      pid: process.pid,
      processResources: PROCESS_RESOURCES,
      profile: "default",
      startedAt: STARTED_AT,
      storage: {
        integrity: "ok" as const,
        journalMode: "wal" as const,
        schemaTag: "maia.node-storage/v2",
        schemaVersion: 2,
      },
    },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});
