import type {
  ManagedProcessExit,
  ManagedProcessResourceSnapshot,
  ManagedProcessSamplingDiagnostics,
  ManagedProcessSnapshot,
  ProcessResourceCapability,
  ProcessResourceSource,
  ProcessTreeSnapshot,
  ResourceValue,
} from "./contract/index.js";
import type {
  ProcessHostMetricValue,
  ProcessHostResourceMetrics,
} from "./host-protocol-contract.js";
import type { ProcessHostSamplingMetrics } from "./host-snapshot.js";
import type {
  NativeProcessHostObservedSnapshot,
  NativeProcessHostSamplingDiagnostics,
} from "./native-host-contract.js";

export type NativeManagedLifecycle = {
  readonly cleanup: ProcessTreeSnapshot["cleanup"];
  readonly exit: ManagedProcessExit | { readonly state: "running" };
};

const unavailable = <TValue>(semantic: string): ResourceValue<TValue> => ({
  reason: "not_sampled_yet",
  semantic,
  state: "unavailable",
});

const projectMetric = (
  metric: ProcessHostMetricValue,
  semantic: string,
  source: ProcessResourceSource,
): ResourceValue<number> => {
  if (metric.state === "unavailable") {
    return { reason: metric.reason, semantic, state: "unavailable" };
  }
  if (metric.value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { reason: "host_data_limit", semantic, state: "unavailable" };
  }
  return { semantic, source, state: "available", value: Number(metric.value) };
};

const emptyResources = (): ManagedProcessResourceSnapshot => ({
  cpuTimeMilliseconds: unavailable("cumulative_cpu_time"),
  fileDescriptorCount: unavailable("open_descriptor_count"),
  ioReadBytes: unavailable("cumulative_io_read_bytes"),
  ioWriteBytes: unavailable("cumulative_io_write_bytes"),
  memoryBytes: unavailable("aggregate_memory_bytes"),
  observedPeakRssBytes: unavailable("observed_peak_resident_set_bytes"),
  processCount: unavailable("active_process_count"),
  rssBytes: unavailable("resident_set_bytes"),
  wallTimeMilliseconds: unavailable("wall_time"),
});

const projectResources = (
  metrics: ProcessHostResourceMetrics,
  source: ProcessResourceSource,
): ManagedProcessResourceSnapshot => ({
  ...projectCoreResources(metrics, source),
  ...projectExtendedResources(metrics, source),
});

const projectCoreResources = (
  metrics: ProcessHostResourceMetrics,
  source: ProcessResourceSource,
) => ({
  cpuTimeMilliseconds: projectMetric(
    metrics.cpuTimeMilliseconds,
    "cumulative_cpu_time",
    source,
  ),
  memoryBytes: projectMetric(
    metrics.memoryBytes,
    "aggregate_memory_bytes",
    source,
  ),
  observedPeakRssBytes: projectMetric(
    metrics.observedPeakRssBytes,
    "observed_peak_resident_set_bytes",
    source,
  ),
  processCount: projectMetric(
    metrics.processCount,
    "active_process_count",
    source,
  ),
  rssBytes: projectMetric(metrics.rssBytes, "resident_set_bytes", source),
});

const projectExtendedResources = (
  metrics: ProcessHostResourceMetrics,
  source: ProcessResourceSource,
) => ({
  fileDescriptorCount: projectMetric(
    metrics.fileDescriptorCount,
    "open_descriptor_count",
    source,
  ),
  ioReadBytes: projectMetric(
    metrics.ioReadBytes,
    "cumulative_io_read_bytes",
    source,
  ),
  ioWriteBytes: projectMetric(
    metrics.ioWriteBytes,
    "cumulative_io_write_bytes",
    source,
  ),
  wallTimeMilliseconds: projectMetric(
    metrics.wallTimeMilliseconds,
    "wall_time",
    "process_host",
  ),
});

type ProjectionInput = {
  readonly capability: ProcessResourceCapability;
  readonly lifecycle: NativeManagedLifecycle;
  readonly observedAt: string;
  readonly snapshot?: NativeProcessHostObservedSnapshot;
  readonly targetSource: ProcessResourceSource;
  readonly treeId: string;
};

export const projectNativeHostSnapshot = (
  input: ProjectionInput,
): ManagedProcessSnapshot => ({
  capability: input.capability,
  cleanup: input.lifecycle.cleanup,
  exit: input.lifecycle.exit,
  host:
    input.snapshot === undefined
      ? emptyResources()
      : projectResources(input.snapshot.host, "process_host"),
  observedAt: input.snapshot?.observedAt ?? input.observedAt,
  target:
    input.snapshot === undefined
      ? emptyResources()
      : projectResources(input.snapshot.target, input.targetSource),
  treeId: input.treeId,
});

const emptySamplingHost = (): ManagedProcessSamplingDiagnostics["host"] => ({
  cpuTimeMilliseconds: unavailable("cumulative_cpu_time"),
  fileDescriptorCount: unavailable("open_descriptor_count"),
  observedPeakRssBytes: unavailable("observed_peak_resident_set_bytes"),
});

const projectSamplingHost = (
  host: ProcessHostSamplingMetrics,
): ManagedProcessSamplingDiagnostics["host"] => ({
  cpuTimeMilliseconds: projectMetric(
    host.cpuTimeMilliseconds,
    "cumulative_cpu_time",
    "process_host",
  ),
  fileDescriptorCount: projectMetric(
    host.fileDescriptorCount,
    "open_descriptor_count",
    "process_host",
  ),
  observedPeakRssBytes: projectMetric(
    host.observedPeakRssBytes,
    "observed_peak_resident_set_bytes",
    "process_host",
  ),
});

export const projectNativeHostSamplingDiagnostics = (
  diagnostics: NativeProcessHostSamplingDiagnostics,
): ManagedProcessSamplingDiagnostics => ({
  host:
    diagnostics.host === undefined
      ? emptySamplingHost()
      : projectSamplingHost(diagnostics.host),
  observedAtMilliseconds: diagnostics.observedAtMilliseconds,
  retainedSampleCount: diagnostics.retainedSampleCount,
  sampleCount: diagnostics.sampleCount,
});
