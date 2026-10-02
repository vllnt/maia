import type { ChildProcess } from "node:child_process";

import { describe, expect, it } from "vitest";

import type {
  ProcessContainmentTier,
  ProcessResourceCapability,
  RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";

import { createInitialSnapshot } from "./snapshot.js";

const request = (
  selectedTier: ProcessContainmentTier,
): RegisteredProcessResourceLaunchRequest => ({
  arguments_: [],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_snapshot", kind: "codex-probe" },
  selectedTier,
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
});

const capability = (
  selectedTier: ProcessContainmentTier,
): ProcessResourceCapability => {
  const nullValue: null = JSON.parse("null");
  return createInitialSnapshot(
    {
      child: {
        exitCode: nullValue,
        signalCode: nullValue,
      } as unknown as ChildProcess,
      request: request(selectedTier),
      startedAtNanos: 0n,
      treeId: `process_${selectedTier}`,
    },
    { currentTimeMillis: 0, monotonicTimeNanos: 0n },
  ).capability;
};

describe("process resource snapshot capability compatibility", () => {
  it.each([
    "cooperative_multi_pgid",
    "hard_containment",
    "vouched_runtime",
  ] as const)(
    "retains the selected %s tier while unavailable properties stay explicit",
    (selectedTier) => {
      const value = capability(selectedTier);
      expect(value.tier).toBe(selectedTier);
      expect(value.survivorCleanup).toMatchObject({
        reason: "not_exposed",
        semantic: "owned_set_empty",
        state: "unavailable",
      });
      expect(
        Object.values(value.limits).every(
          (entry) => entry.state === "unavailable",
        ),
      ).toBe(true);
      expect(
        Object.values(value.metrics).every(
          (entry) => entry.state === "unavailable",
        ),
      ).toBe(true);
    },
  );
});
