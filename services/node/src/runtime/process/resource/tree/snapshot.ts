import type { ChildProcess } from "node:child_process";

import {
  type ProcessCapabilityAvailability,
  type ProcessResourceCapability,
  processResourcePolicy,
  type ProcessResourceSource,
  type ProcessTerminationReason,
  type ProcessTreeSnapshot,
  type RegisteredProcessResourceLaunchRequest,
  type ResourceUnavailableReason,
  type ResourceValue,
} from "../contract/index.js";

import type { SampledProcessRow } from "./sampler.js";

export type SampleObservation = {
  readonly currentTimeMillis: number;
  readonly monotonicTimeNanos: bigint;
};

export type SnapshotEntry = {
  readonly child: ChildProcess;
  latest: ProcessTreeSnapshot;
  observedPeakRssBytes?: number;
  readonly processGroupId: number;
  readonly recent: ProcessTreeSnapshot[];
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly startedAtNanos: bigint;
  readonly treeId: string;
};

const unavailableCapability = (
  semantic: string,
): ProcessCapabilityAvailability => ({
  reason: "not_exposed",
  semantic,
  state: "unavailable",
});

const resourceCapability = (
  entry: Pick<SnapshotEntry, "request">,
): ProcessResourceCapability => ({
  limits: {
    cpuTime: unavailableCapability("cumulative_cpu_time_limit"),
    memory: unavailableCapability("aggregate_memory_limit"),
    processCount: unavailableCapability("active_process_limit"),
    wallTime: unavailableCapability("wall_time_limit"),
  },
  metrics: {
    cpuTime: unavailableCapability("cumulative_cpu_time"),
    fileDescriptorCount: unavailableCapability("open_descriptor_count"),
    ioRead: unavailableCapability("cumulative_io_read_bytes"),
    ioWrite: unavailableCapability("cumulative_io_write_bytes"),
    memory: unavailableCapability("aggregate_memory_bytes"),
    observedPeakRss: unavailableCapability("observed_peak_resident_set_bytes"),
    processCount: unavailableCapability("active_process_count"),
    rss: unavailableCapability("resident_set_bytes"),
    wallTime: unavailableCapability("wall_time"),
  },
  survivorCleanup: unavailableCapability("owned_set_empty"),
  tier: entry.request.selectedTier,
});

const unavailable = <TValue>(
  reason: ResourceUnavailableReason,
  semantic: string,
): ResourceValue<TValue> => ({ reason, semantic, state: "unavailable" });

const available = <TValue>(
  value: TValue,
  semantic: string,
  source: ProcessResourceSource = "ps",
): ResourceValue<TValue> => ({ semantic, source, state: "available", value });

const observedAt = (currentTimeMillis: number): string =>
  new Date(currentTimeMillis).toISOString();

const wallTimeMilliseconds = (
  entry: Pick<SnapshotEntry, "startedAtNanos">,
  monotonicTimeNanos: bigint,
): number =>
  Math.max(0, Number(monotonicTimeNanos - entry.startedAtNanos) / 1_000_000);

const processExit = (
  entry: Pick<SnapshotEntry, "child">,
): ProcessTreeSnapshot["exit"] =>
  entry.child.exitCode === null && entry.child.signalCode === null
    ? { state: "running" }
    : {
        code: entry.child.exitCode,
        signal: entry.child.signalCode,
        state: "exited",
      };

export const createInitialSnapshot = (
  entry: Pick<SnapshotEntry, "child" | "request" | "startedAtNanos" | "treeId">,
  observation: SampleObservation,
): ProcessTreeSnapshot => ({
  capability: resourceCapability(entry),
  cleanup: { state: "active" },
  cpuTimeMilliseconds: unavailable("not_sampled_yet", "cumulative_cpu_time"),
  exit: processExit(entry),
  fileDescriptorCount: unavailable("not_sampled_yet", "open_descriptor_count"),
  ioReadBytes: unavailable("not_sampled_yet", "cumulative_io_read_bytes"),
  ioWriteBytes: unavailable("not_sampled_yet", "cumulative_io_write_bytes"),
  memoryBytes: unavailable("not_exposed", "aggregate_memory_bytes"),
  observedAt: observedAt(observation.currentTimeMillis),
  observedPeakRssBytes: unavailable(
    "not_sampled_yet",
    "observed_peak_resident_set_bytes",
  ),
  processCount: unavailable("not_sampled_yet", "active_process_count"),
  rssBytes: unavailable("not_sampled_yet", "resident_set_bytes"),
  treeId: entry.treeId,
  wallTimeMilliseconds: wallTimeMilliseconds(
    entry,
    observation.monotonicTimeNanos,
  ),
});

export const appendSnapshot = (
  entry: SnapshotEntry,
  snapshot: ProcessTreeSnapshot,
): void => {
  entry.latest = snapshot;
  entry.recent.push(snapshot);
  if (entry.recent.length > processResourcePolicy.maximumRawSamplesPerTree) {
    entry.recent.splice(
      0,
      entry.recent.length - processResourcePolicy.maximumRawSamplesPerTree,
    );
  }
};

const rowsForEntry = (
  rows: readonly SampledProcessRow[],
  entry: SnapshotEntry,
): readonly SampledProcessRow[] =>
  rows.filter(({ processGroupId }) => processGroupId === entry.processGroupId);

const aggregateResource = (
  rows: readonly SampledProcessRow[],
  select: (row: SampledProcessRow) => ResourceValue<number>,
  semantic: string,
): ResourceValue<number> =>
  rows.reduce<ResourceValue<number>>(
    (total, row) => {
      if (total.state === "unavailable") return total;
      const value = select(row);
      return value.state === "unavailable"
        ? unavailable(value.reason, semantic)
        : available(total.value + value.value, semantic, value.source);
    },
    available(0, semantic, "procfs"),
  );

export const makeUnavailableSnapshot = (
  entry: SnapshotEntry,
  reason: ResourceUnavailableReason,
  observation: SampleObservation,
): ProcessTreeSnapshot => ({
  ...entry.latest,
  cpuTimeMilliseconds: unavailable(reason, "cumulative_cpu_time"),
  exit: processExit(entry),
  fileDescriptorCount: unavailable(reason, "open_descriptor_count"),
  ioReadBytes: unavailable(reason, "cumulative_io_read_bytes"),
  ioWriteBytes: unavailable(reason, "cumulative_io_write_bytes"),
  memoryBytes: unavailable("not_exposed", "aggregate_memory_bytes"),
  observedAt: observedAt(observation.currentTimeMillis),
  observedPeakRssBytes:
    entry.observedPeakRssBytes === undefined
      ? unavailable(reason, "observed_peak_resident_set_bytes")
      : available(
          entry.observedPeakRssBytes,
          "observed_peak_resident_set_bytes",
        ),
  processCount: unavailable(reason, "active_process_count"),
  rssBytes: unavailable(reason, "resident_set_bytes"),
  wallTimeMilliseconds: wallTimeMilliseconds(
    entry,
    observation.monotonicTimeNanos,
  ),
});

const sampledResourceValues = (
  entry: SnapshotEntry,
  owned: readonly SampledProcessRow[],
) => {
  const cpuTimeMilliseconds = owned.reduce(
    (total, row) => total + row.cpuTimeMilliseconds,
    0,
  );
  const rssBytes = owned.reduce((total, row) => total + row.residentBytes, 0);
  const observedPeakRssBytes = Math.max(
    entry.observedPeakRssBytes ?? rssBytes,
    rssBytes,
  );
  entry.observedPeakRssBytes = observedPeakRssBytes;
  return { cpuTimeMilliseconds, observedPeakRssBytes, rssBytes };
};

const sampledAggregateValues = (
  owned: readonly SampledProcessRow[],
): Pick<
  ProcessTreeSnapshot,
  "fileDescriptorCount" | "ioReadBytes" | "ioWriteBytes"
> => ({
  fileDescriptorCount: aggregateResource(
    owned,
    (row) => row.fileDescriptorCount,
    "open_descriptor_count",
  ),
  ioReadBytes: aggregateResource(
    owned,
    (row) => row.ioReadBytes,
    "cumulative_io_read_bytes",
  ),
  ioWriteBytes: aggregateResource(
    owned,
    (row) => row.ioWriteBytes,
    "cumulative_io_write_bytes",
  ),
});

const makeAvailableSnapshot = (
  entry: SnapshotEntry,
  owned: readonly SampledProcessRow[],
  observation: SampleObservation,
): ProcessTreeSnapshot => {
  const resources = sampledResourceValues(entry, owned);
  return {
    ...sampledAggregateValues(owned),
    capability: resourceCapability(entry),
    cleanup: entry.latest.cleanup,
    cpuTimeMilliseconds: available(
      resources.cpuTimeMilliseconds,
      "cumulative_cpu_time",
    ),
    exit: processExit(entry),
    memoryBytes: unavailable("not_exposed", "aggregate_memory_bytes"),
    observedAt: observedAt(observation.currentTimeMillis),
    observedPeakRssBytes: available(
      resources.observedPeakRssBytes,
      "observed_peak_resident_set_bytes",
    ),
    processCount: available(owned.length, "active_process_count"),
    rssBytes: available(resources.rssBytes, "resident_set_bytes"),
    treeId: entry.treeId,
    wallTimeMilliseconds: wallTimeMilliseconds(
      entry,
      observation.monotonicTimeNanos,
    ),
  };
};

export const sampleEntry = (
  entry: SnapshotEntry,
  rows: readonly SampledProcessRow[],
  observation: SampleObservation,
): ProcessTreeSnapshot => {
  const owned = rowsForEntry(rows, entry);
  return owned.length === 0
    ? makeUnavailableSnapshot(
        entry,
        "process_exited_before_sample",
        observation,
      )
    : makeAvailableSnapshot(entry, owned, observation);
};

export const makeCleanupSnapshot = (
  entry: SnapshotEntry,
  cleanup: ProcessTreeSnapshot["cleanup"],
  observation: SampleObservation,
): ProcessTreeSnapshot => ({
  ...entry.latest,
  cleanup,
  exit: processExit(entry),
  observedAt: observedAt(observation.currentTimeMillis),
  wallTimeMilliseconds: wallTimeMilliseconds(
    entry,
    observation.monotonicTimeNanos,
  ),
});

const hardResourceViolation = (
  entry: SnapshotEntry,
  snapshot: ProcessTreeSnapshot,
): ProcessTerminationReason | undefined => {
  if (
    snapshot.processCount.state === "available" &&
    snapshot.processCount.value > entry.request.limits.maximumProcessCount
  ) {
    return "process_count_limit";
  }
  if (
    snapshot.cpuTimeMilliseconds.state === "available" &&
    snapshot.cpuTimeMilliseconds.value >
      entry.request.limits.maximumCpuTimeMilliseconds
  ) {
    return "cpu_time_limit";
  }
  return undefined;
};

export const policyViolation = (
  entry: SnapshotEntry,
  snapshot: ProcessTreeSnapshot,
): ProcessTerminationReason | undefined => {
  if (
    snapshot.wallTimeMilliseconds >
    entry.request.limits.maximumWallTimeMilliseconds
  ) {
    return "wall_time_limit";
  }
  return entry.request.selectedTier === "hard_containment"
    ? hardResourceViolation(entry, snapshot)
    : undefined;
};
