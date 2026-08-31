import type { ChildProcess } from "node:child_process";

import { Deferred } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../errors.js";

import type { RegisteredProcessResourceLaunchRequest } from "./contract.js";
import type { LinuxProcessIdentity } from "./linux-process-identity.js";
import type { ManagedEntry } from "./managed-tree.js";
import { processResourcePolicy } from "./policy.js";
import type { SampledProcessRow } from "./sampler.js";
import { sampleViolationsForEntries, trackSampledMembers } from "./sampling.js";
import { createInitialSnapshot } from "./snapshot.js";

const request: RegisteredProcessResourceLaunchRequest = {
  arguments_: [],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: processResourcePolicy.maximumProcessCount,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_sample", kind: "codex-probe" },
  selectedTier: "vouched_runtime",
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
};

const makeEntry = (treeId: string, processGroupId: number): ManagedEntry => {
  const nullValue: null = JSON.parse("null");
  const child = {
    exitCode: nullValue,
    signalCode: nullValue,
    stdio: [],
  };
  const identity: LinuxProcessIdentity = {
    processGroupId,
    processId: processGroupId,
    startTimeTicks: 1n,
  };
  const partial = {
    child: child as unknown as ChildProcess,
    cleanupAttempts: 0,
    cleanupCompleted: Deferred.makeUnsafe<NodeRuntimeError | undefined>(),
    cleanupStarted: false,
    leaderIdentity: {
      platform: "linux" as const,
      state: "available" as const,
      value: identity,
    },
    permit: { cleanupUnknown: false, released: false },
    processGroupId,
    recent: [],
    request,
    startedAtNanos: 0n,
    trackedMembers: new Map([[processGroupId, identity]]),
    treeId,
  };
  const entry: ManagedEntry = {
    ...partial,
    latest: createInitialSnapshot(partial, {
      currentTimeMillis: 0,
      monotonicTimeNanos: 0n,
    }),
  };
  entry.recent.push(entry.latest);
  return entry;
};

const row = (identity: LinuxProcessIdentity): SampledProcessRow => ({
  cpuTimeMilliseconds: 10,
  fileDescriptorCount: {
    semantic: "open_descriptor_count",
    source: "procfs",
    state: "available",
    value: 3,
  },
  ioReadBytes: {
    semantic: "cumulative_io_read_bytes",
    source: "procfs",
    state: "available",
    value: 4,
  },
  ioWriteBytes: {
    semantic: "cumulative_io_write_bytes",
    source: "procfs",
    state: "available",
    value: 5,
  },
  processGroupId: identity.processGroupId,
  processId: identity.processId,
  processIdentity: identity,
  residentBytes: 1024,
});

describe("process resource per-entry sampling", () => {
  it("prunes stale tracked identities on every successful sample", () => {
    const entry = makeEntry("process_prune", 41);
    entry.trackedMembers.set(999, {
      processGroupId: 41,
      processId: 999,
      startTimeTicks: 1n,
    });
    const member = { processGroupId: 41, processId: 42, startTimeTicks: 2n };
    expect(trackSampledMembers(entry, [row(member)])).toBe(true);
    expect(new Set(entry.trackedMembers.keys())).toEqual(new Set([41, 42]));
  });

  it("caps tracked members and falls back to the launch leader only", () => {
    const entry = makeEntry("process_cap", 41);
    const rows = Array.from(
      { length: processResourcePolicy.maximumTrackedMembersPerTree },
      (_, index) => {
        const identity = {
          processGroupId: 41,
          processId: 1000 + index,
          startTimeTicks: BigInt(index + 2),
        };
        return row(identity);
      },
    );
    expect(trackSampledMembers(entry, rows)).toBe(false);
    expect([...entry.trackedMembers.keys()]).toEqual([41]);
  });

  it("isolates one entry identity race without invalidating another tree", () => {
    const raced = makeEntry("process_raced", 41);
    const stable = makeEntry("process_stable", 42);
    const stableIdentity = {
      processGroupId: 42,
      processId: 42,
      startTimeTicks: 1n,
    };
    const violations = sampleViolationsForEntries({
      active: [raced, stable],
      identityReasons: new Map([[raced.treeId, "process_churn"]]),
      observation: { currentTimeMillis: 1, monotonicTimeNanos: 1_000_000n },
      rows: [row(stableIdentity)],
    });
    expect(violations.map(({ entry }) => entry.treeId)).toEqual([raced.treeId]);
    expect(raced.latest.processCount).toEqual({
      reason: "process_churn",
      semantic: "active_process_count",
      state: "unavailable",
    });
    expect(stable.latest.processCount).toEqual({
      semantic: "active_process_count",
      source: "ps",
      state: "available",
      value: 1,
    });
    expect(stable.latest.cleanup).toEqual({ state: "active" });
  });
});
