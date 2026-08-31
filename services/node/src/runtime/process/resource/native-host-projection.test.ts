import { describe, expect, it } from "vitest";

import {
  processHostCapabilityBit,
  type ProcessHostMetricValue,
  type ProcessHostResourceMetrics,
} from "./host-protocol-contract.js";
import { nativeHostCapability } from "./native-host-capability.js";
import { projectNativeHostSnapshot } from "./native-host-projection.js";

const available = (value: bigint): ProcessHostMetricValue => ({
  state: "available",
  value,
});

const metrics = (value: bigint): ProcessHostResourceMetrics => ({
  cpuTimeMilliseconds: available(value),
  fileDescriptorCount: available(value),
  ioReadBytes: available(value),
  ioWriteBytes: available(value),
  memoryBytes: available(value),
  observedPeakRssBytes: available(value),
  processCount: available(value),
  rssBytes: available(value),
  wallTimeMilliseconds: available(value),
});

const vouchedBitmap =
  processHostCapabilityBit.targetWallTimeLimit |
  processHostCapabilityBit.targetCpuTimeMetric |
  processHostCapabilityBit.targetWallTimeMetric |
  processHostCapabilityBit.hostWallTimeMetric;

const windowsBitmap =
  processHostCapabilityBit.targetCpuTimeLimit |
  processHostCapabilityBit.targetMemoryLimit |
  processHostCapabilityBit.targetProcessCountLimit |
  processHostCapabilityBit.targetWallTimeLimit |
  processHostCapabilityBit.targetCpuTimeMetric |
  processHostCapabilityBit.targetMemoryMetric |
  processHostCapabilityBit.targetProcessCountMetric |
  processHostCapabilityBit.targetIoReadMetric |
  processHostCapabilityBit.targetIoWriteMetric |
  processHostCapabilityBit.targetWallTimeMetric |
  processHostCapabilityBit.survivorCleanup;

describe("native process-host resource projection", () => {
  it("reports the vouched tier's cooperative and unavailable guarantees truthfully", () => {
    const capability = nativeHostCapability(
      vouchedBitmap,
      "vouched_runtime",
      "darwin-arm64",
    );

    expect(capability).toMatchObject({
      limits: {
        cpuTime: { reason: "not_exposed", state: "unavailable" },
        memory: { reason: "not_exposed", state: "unavailable" },
        processCount: { reason: "not_exposed", state: "unavailable" },
        wallTime: {
          enforcement: "cooperative",
          source: "process_host",
          state: "available",
        },
      },
      metrics: {
        cpuTime: {
          source: "darwin_process_group",
          state: "available",
        },
      },
      survivorCleanup: { reason: "not_exposed", state: "unavailable" },
      tier: "vouched_runtime",
    });
  });

  it("labels the multi-PGID tier as a descendant snapshot without claiming survivor cleanup", () => {
    const capability = nativeHostCapability(
      vouchedBitmap,
      "cooperative_multi_pgid",
      "darwin-arm64",
    );

    expect(capability).toMatchObject({
      metrics: {
        cpuTime: {
          source: "darwin_descendant_snapshot",
          state: "available",
        },
      },
      survivorCleanup: { reason: "not_exposed", state: "unavailable" },
      tier: "cooperative_multi_pgid",
    });
  });

  it("keeps helper and target accounting separate", () => {
    const capability = nativeHostCapability(
      vouchedBitmap,
      "vouched_runtime",
      "darwin-arm64",
    );
    const snapshot = projectNativeHostSnapshot({
      capability,
      lifecycle: {
        cleanup: { state: "active" },
        exit: { state: "running" },
      },
      observedAt: "2026-08-10T00:00:00.000Z",
      snapshot: {
        capabilityBitmap: vouchedBitmap,
        host: metrics(2n),
        observedAt: "2026-08-10T00:00:01.000Z",
        target: metrics(3n),
      },
      targetSource: "darwin_process_group",
      treeId: "process_projection",
    });

    expect(snapshot.host.rssBytes).toEqual({
      semantic: "resident_set_bytes",
      source: "process_host",
      state: "available",
      value: 2,
    });
    expect(snapshot.target.rssBytes).toEqual({
      semantic: "resident_set_bytes",
      source: "darwin_process_group",
      state: "available",
      value: 3,
    });
    expect(snapshot.observedAt).toBe("2026-08-10T00:00:01.000Z");
  });

  it("reports exact Windows Job Object limit and accounting semantics", () => {
    const capability = nativeHostCapability(
      windowsBitmap,
      "hard_containment",
      "win32-x64",
    );

    expect(capability).toMatchObject({
      limits: {
        cpuTime: {
          enforcement: "hard",
          semantic: "cumulative_user_mode_time_limit",
          source: "windows_job",
          state: "available",
        },
        memory: {
          enforcement: "hard",
          semantic: "aggregate_committed_memory_limit",
          source: "windows_job",
          state: "available",
        },
      },
      metrics: {
        memory: {
          semantic: "peak_job_committed_memory_bytes",
          source: "windows_job",
          state: "available",
        },
        observedPeakRss: { reason: "not_exposed", state: "unavailable" },
        rss: { reason: "not_exposed", state: "unavailable" },
      },
      survivorCleanup: {
        enforcement: "hard",
        source: "windows_job",
        state: "available",
      },
    });
  });

  it("rejects uint64 metrics that cannot be represented exactly", () => {
    const capability = nativeHostCapability(
      vouchedBitmap,
      "vouched_runtime",
      "darwin-arm64",
    );
    const snapshot = projectNativeHostSnapshot({
      capability,
      lifecycle: {
        cleanup: { state: "active" },
        exit: { state: "running" },
      },
      observedAt: "2026-08-10T00:00:00.000Z",
      snapshot: {
        capabilityBitmap: vouchedBitmap,
        host: metrics(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
        observedAt: "2026-08-10T00:00:01.000Z",
        target: metrics(1n),
      },
      targetSource: "darwin_process_group",
      treeId: "process_projection_overflow",
    });

    expect(snapshot.host.cpuTimeMilliseconds).toEqual({
      reason: "host_data_limit",
      semantic: "cumulative_cpu_time",
      state: "unavailable",
    });
  });
});
