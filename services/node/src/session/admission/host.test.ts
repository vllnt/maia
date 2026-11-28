import { describe, expect, it } from "vitest";

import {
  diskReading,
  hostFactsOf,
  linuxMemoryAvailablePercent,
  memoryAvailablePercent,
} from "./host.js";

describe("host disk facts", () => {
  it("reads the free share and the size of the disk from its block counts", () => {
    expect(
      diskReading({ bavail: 250_000n, blocks: 1_000_000n, bsize: 4096n }),
    ).toEqual({ diskFreePercent: 25, diskTotalBytes: 4_096_000_000 });
  });
  it("keeps a disk with no blocks unavailable, with no size, never zero", () => {
    const reading = diskReading({ bavail: 0n, blocks: 0n, bsize: 4096n });
    expect(reading.diskFreePercent).toBeNaN();
    expect("diskTotalBytes" in reading).toBe(false);
  });
  it("gives a client the three readings and never the disk's size", () => {
    expect(
      hostFactsOf({
        diskFreePercent: 25,
        diskTotalBytes: 4_096_000_000,
        loadPerCpu: 0.5,
        memoryAvailablePercent: 40,
      }),
    ).toStrictEqual({
      diskFreePercent: 25,
      loadPerCpu: 0.5,
      memoryAvailablePercent: 40,
    });
  });
});

describe("host memory facts", () => {
  it("uses Linux MemAvailable, including reclaimable memory, rather than MemFree", () => {
    expect(
      linuxMemoryAvailablePercent(
        "MemTotal: 1000 kB\nMemFree: 1 kB\nMemAvailable: 100 kB\n",
      ),
    ).toBe(10);
    expect(
      linuxMemoryAvailablePercent("MemTotal: 1000 kB\nMemAvailable: 0 kB\n"),
    ).toBe(0);
  });
  it("keeps missing or impossible Linux facts unavailable", () => {
    [
      "",
      "MemTotal: 1000 kB\nMemFree: 100 kB\n",
      "MemTotal: 0 kB\nMemAvailable: 1 kB\n",
      "MemTotal: 100 kB\nMemAvailable: 101 kB\n",
    ].forEach((text) => {
      expect(linuxMemoryAvailablePercent(text)).toBeNaN();
    });
  });
  it("converts the native available-memory reading without treating missing data as zero", () => {
    expect(memoryAvailablePercent(1000, 100)).toBe(10);
    expect(memoryAvailablePercent(1000, 0)).toBe(0);
    (
      [
        [0, 0],
        [1000, -1],
        [1000, 1001],
        [Number.NaN, 100],
        [1000, Number.NaN],
        [Number.POSITIVE_INFINITY, 100],
      ] as const
    ).forEach(([total, available]) => {
      expect(memoryAvailablePercent(total, available)).toBeNaN();
    });
  });
});
