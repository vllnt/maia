import type {
  ProcessCapabilityAvailability,
  ProcessContainmentTier,
  ProcessResourceCapability,
  ProcessResourceSource,
} from "./contract/index.js";
import {
  processHostCapabilityBit,
  type ProcessHostTargetTriple,
} from "./host-protocol-contract.js";

const unavailable = (semantic: string): ProcessCapabilityAvailability => ({
  reason: "not_exposed",
  semantic,
  state: "unavailable",
});

const available = (
  semantic: string,
  source: ProcessResourceSource,
  enforcement: "cooperative" | "hard" | "observed",
): ProcessCapabilityAvailability => ({
  enforcement,
  semantic,
  source,
  state: "available",
});

const targetSource = (
  targetTriple: ProcessHostTargetTriple,
  tier: ProcessContainmentTier,
): ProcessResourceSource => {
  switch (targetTriple) {
    case "darwin-arm64":
      return tier === "cooperative_multi_pgid" ||
        tier === "cooperative_pi_rpc_conversation" ||
        tier === "local_user_interactive_terminal"
        ? "darwin_descendant_snapshot"
        : "darwin_process_group";
    case "linux-arm64":
    case "linux-x64":
      return "linux_cgroup";
    case "win32-x64":
      return "windows_job";
  }
};

type CapabilityInput = {
  readonly bit: bigint;
  readonly bitmap: bigint;
  readonly enforcement: "cooperative" | "hard" | "observed";
  readonly semantic: string;
  readonly source: ProcessResourceSource;
};

const capability = (input: CapabilityInput): ProcessCapabilityAvailability =>
  (input.bitmap & input.bit) === 0n
    ? unavailable(input.semantic)
    : available(input.semantic, input.source, input.enforcement);

const capabilityFor =
  (bitmap: bigint, source: ProcessResourceSource) =>
  (
    bit: bigint,
    semantic: string,
    enforcement: "cooperative" | "hard" | "observed" = "observed",
  ): ProcessCapabilityAvailability =>
    capability({ bit, bitmap, enforcement, semantic, source });

type NativeCapabilityInput = {
  readonly bitmap: bigint;
  readonly source: ProcessResourceSource;
  readonly targetTriple: ProcessHostTargetTriple;
  readonly tier: ProcessContainmentTier;
};

const targetLimitCapabilities = (
  input: NativeCapabilityInput,
): Omit<ProcessResourceCapability["limits"], "wallTime"> => {
  const target = capabilityFor(input.bitmap, input.source);
  return {
    cpuTime: target(
      processHostCapabilityBit.targetCpuTimeLimit,
      input.targetTriple === "win32-x64"
        ? "cumulative_user_mode_time_limit"
        : "cumulative_cpu_time_limit",
      "hard",
    ),
    memory: target(
      processHostCapabilityBit.targetMemoryLimit,
      input.targetTriple === "win32-x64"
        ? "aggregate_committed_memory_limit"
        : "aggregate_memory_limit",
      "hard",
    ),
    processCount: target(
      processHostCapabilityBit.targetProcessCountLimit,
      "active_process_limit",
      "hard",
    ),
  };
};

const limitCapabilities = (
  input: NativeCapabilityInput,
): ProcessResourceCapability["limits"] => ({
  ...targetLimitCapabilities(input),
  wallTime: capabilityFor(input.bitmap, "process_host")(
    processHostCapabilityBit.targetWallTimeLimit,
    "wall_time_limit",
    input.tier === "hard_containment" ? "hard" : "cooperative",
  ),
});

const coreMetricCapabilities = (
  input: NativeCapabilityInput,
): Pick<
  ProcessResourceCapability["metrics"],
  "cpuTime" | "memory" | "observedPeakRss" | "processCount" | "rss"
> => {
  const target = capabilityFor(input.bitmap, input.source);
  return {
    cpuTime: target(
      processHostCapabilityBit.targetCpuTimeMetric,
      "cumulative_cpu_time",
    ),
    memory: target(
      processHostCapabilityBit.targetMemoryMetric,
      input.targetTriple === "win32-x64"
        ? "peak_job_committed_memory_bytes"
        : "aggregate_memory_bytes",
    ),
    observedPeakRss: target(
      processHostCapabilityBit.targetObservedPeakRssMetric,
      "observed_peak_resident_set_bytes",
    ),
    processCount: target(
      processHostCapabilityBit.targetProcessCountMetric,
      "active_process_count",
    ),
    rss: target(processHostCapabilityBit.targetRssMetric, "resident_set_bytes"),
  };
};

const extendedMetricCapabilities = (
  bitmap: bigint,
  source: ProcessResourceSource,
): Pick<
  ProcessResourceCapability["metrics"],
  "fileDescriptorCount" | "ioRead" | "ioWrite" | "wallTime"
> => {
  const target = capabilityFor(bitmap, source);
  const host = capabilityFor(bitmap, "process_host");
  return {
    fileDescriptorCount: target(
      processHostCapabilityBit.targetFileDescriptorMetric,
      "open_descriptor_count",
    ),
    ioRead: target(
      processHostCapabilityBit.targetIoReadMetric,
      "cumulative_io_read_bytes",
    ),
    ioWrite: target(
      processHostCapabilityBit.targetIoWriteMetric,
      "cumulative_io_write_bytes",
    ),
    wallTime: host(processHostCapabilityBit.targetWallTimeMetric, "wall_time"),
  };
};

const metricCapabilities = (
  input: NativeCapabilityInput,
): ProcessResourceCapability["metrics"] => ({
  ...coreMetricCapabilities(input),
  ...extendedMetricCapabilities(input.bitmap, input.source),
});

export const nativeHostCapability = (
  bitmap: bigint,
  tier: ProcessContainmentTier,
  targetTriple: ProcessHostTargetTriple,
): ProcessResourceCapability => {
  const source = targetSource(targetTriple, tier);
  const target = capabilityFor(bitmap, source);
  const input = { bitmap, source, targetTriple, tier };
  return {
    limits: limitCapabilities(input),
    metrics: metricCapabilities(input),
    survivorCleanup: target(
      processHostCapabilityBit.survivorCleanup,
      "owned_set_empty",
      "hard",
    ),
    tier,
  };
};

export const nativeHostTargetSource = targetSource;
