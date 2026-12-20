import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerHealth,
} from "../contract/index.js";

/** The health a stub base manager reports: idle, with room for every tree. */
export const fakeHealth = (): ProcessResourceManagerHealth => ({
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
  observations: {} as ProcessResourceManagerHealth["observations"],
  pressure: "healthy",
  supervision: { trackedTrees: 0, watcherFibers: 0 },
});

/** The process a stub base manager hands back for a launch it accepts. */
export const fakeManaged = (): ManagedProcess =>
  ({ control: "process" }) as ManagedProcess;

/** A Codex probe launch, which other test launches start from. */
export const baseRequest = (): ProcessResourceLaunchRequest => ({
  arguments_: ["status"],
  environment: { ["LANG"]: "C" },
  executable: "/opt/maia/bin/codex",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 120_000,
  },
  owner: { commandId: "command_probe_01", kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp",
});
