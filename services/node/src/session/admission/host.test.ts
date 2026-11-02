import { describe, expect, it } from "vitest";

import { linuxMemoryAvailablePercent, memoryAvailablePercent } from "./host.js";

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
