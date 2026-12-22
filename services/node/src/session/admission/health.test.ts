import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../../configuration/index.js";

import {
  contributorResources,
  HostHealthWindow,
  hostStatusOf,
  makeContributorWindow,
  readHostStatus,
} from "./health.js";

const GIB = 1024 ** 3;
const AT = "2026-08-01T12:00:00.000Z";
const config = {
  ...defaultHeadroomConfig,
  maximumLoadPerCpu: 1,
  minimumDiskFreeGib: 10,
  minimumDiskFreePercent: 10,
  minimumMemoryAvailablePercent: 5,
  warnMemoryAvailablePercent: 20,
};
const boundary = {
  cpuCores: 8,
  diskFreePercent: 2,
  diskTotalBytes: 500 * GIB,
  loadPerCpu: 1,
  memoryAvailableBytes: 2 * GIB,
  memoryAvailablePercent: 5,
  memoryTotalBytes: 40 * GIB,
};

describe("Node host health", () => {
  it("warns before the effective disk floor without refusing new work", () => {
    const sample = {
      ...boundary,
      diskFreePercent: 2.3,
      memoryAvailablePercent: 25,
    };
    expect(
      hostStatusOf(config, sample, { observedAt: AT }).hostHealth,
    ).toMatchObject({
      diskFreeGib: 11.5,
      pressure: { level: "warn", resources: ["disk"] },
    });
    expect(
      hostStatusOf(
        config,
        { ...sample, diskFreePercent: 2 },
        { observedAt: AT },
      ).hostHealth?.pressure,
    ).toEqual({ level: "warn", resources: ["disk"] });
    expect(
      hostStatusOf(
        config,
        { ...sample, diskFreePercent: 2.5 },
        { observedAt: AT },
      ).hostHealth?.pressure,
    ).toEqual({ level: "ok", resources: [] });
    expect(
      hostStatusOf({ ...config, minimumDiskFreePercent: 0 }, sample, {
        observedAt: AT,
      }).hostHealth?.pressure,
    ).toEqual({ level: "ok", resources: [] });
  });

  it("reports a disk warning alongside a CPU overload", () => {
    const sample = { ...boundary, diskFreePercent: 2.3, loadPerCpu: 2 };
    expect(
      hostStatusOf(config, sample, { observedAt: AT }).hostHealth,
    ).toMatchObject({
      diskPressure: "warn",
      pressure: { level: "overloaded", resources: ["cpu"] },
    });
  });

  it("keeps disk warning independent when CPU is unavailable", () => {
    const sample = {
      ...boundary,
      diskFreePercent: 2.3,
      loadPerCpu: Number.NaN,
    };
    const health = hostStatusOf(config, sample, { observedAt: AT }).hostHealth;
    expect(health?.diskPressure).toBe("warn");
    expect(health?.pressure).toBeUndefined();
  });

  it("keeps the original detailed verdict for older clients", () => {
    const sample = { ...boundary, diskFreePercent: 2.3 };
    const previous = hostStatusOf(config, sample, {
      includeWarnings: false,
      observedAt: AT,
    }).hostHealth;
    expect(previous?.pressure).toEqual({
      level: "busy",
      resources: ["memory"],
    });
    expect(previous).not.toHaveProperty("diskPressure");
  });

  it("uses the admission boundaries and reports the existing memory warning", () => {
    const sample = { ...boundary, diskFreePercent: 3 };
    expect(hostStatusOf(config, sample, { observedAt: AT }).hostHealth).toEqual(
      {
        cpuCores: 8,
        diskFreeGib: 15,
        diskFreePercent: 3,
        diskPressure: "ok",
        diskTotalGib: 500,
        loadPerCpu: 1,
        memoryAvailableGib: 2,
        memoryAvailablePercent: 5,
        memoryTotalGib: 40,
        observedAt: AT,
        pressure: { level: "busy", resources: ["memory"] },
      },
    );
    expect(
      hostStatusOf(
        config,
        { ...sample, memoryAvailablePercent: 20 },
        { observedAt: AT },
      ).hostHealth?.pressure,
    ).toEqual({ level: "ok", resources: [] });
    expect(
      hostStatusOf(
        config,
        {
          ...boundary,
          diskFreePercent: 1.99,
          loadPerCpu: 1.01,
          memoryAvailablePercent: 4.99,
        },
        { observedAt: AT },
      ).hostHealth?.pressure,
    ).toEqual({ level: "overloaded", resources: ["cpu", "memory", "disk"] });
  });

  it("preserves observed overload and omits a verdict when the rest is unknown", () => {
    const partial = {
      ...boundary,
      diskFreePercent: Number.NaN,
      diskTotalBytes: Number.NaN,
    };
    const healthyCpu = hostStatusOf(config, partial, { observedAt: AT });
    expect(healthyCpu.host).toBeUndefined();
    expect(healthyCpu.hostHealth).toMatchObject({
      loadPerCpu: 1,
      memoryAvailablePercent: 5,
    });
    expect(healthyCpu.hostHealth).not.toHaveProperty("diskFreeGib");
    expect(healthyCpu.hostHealth).not.toHaveProperty("pressure");
    expect(
      hostStatusOf(config, { ...partial, loadPerCpu: 2 }, { observedAt: AT })
        .hostHealth?.pressure,
    ).toEqual({ level: "overloaded", resources: ["cpu"] });
  });

  it.effect("samples one CPU window for all pressure readers", () =>
    Effect.gen(function* () {
      const ticks = yield* Ref.make({
        cpuCores: 2,
        idle: 100,
        loadPerCpu: 1,
        total: 200,
      });
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const { cpu } = yield* HostHealthWindow;
        const status = readHostStatus(directory, "pressure", cpu);
        const read = (
          ms: number,
          {
            cpuCores = 2,
            idle,
            total,
          }: {
            readonly cpuCores?: number;
            readonly idle: number;
            readonly total: number;
          },
        ) =>
          Effect.gen(function* () {
            yield* TestClock.adjust(ms);
            yield* Ref.set(ticks, { cpuCores, idle, loadPerCpu: 1, total });
            return (yield* status).hostHealth;
          });
        expect((yield* status).hostHealth).not.toHaveProperty("cpuUsedPercent");
        expect(yield* read(1000, { idle: 125, total: 300 })).toHaveProperty(
          "cpuUsedPercent",
          75,
        );
        expect(yield* read(999, { idle: 195, total: 400 })).toHaveProperty(
          "cpuUsedPercent",
          75,
        );
        expect(yield* read(1, { idle: 225, total: 500 })).toHaveProperty(
          "cpuUsedPercent",
          50,
        );
        expect(yield* read(60_000, { idle: 226, total: 600 })).toHaveProperty(
          "cpuUsedPercent",
          99,
        );
        expect(
          yield* read(60_001, { idle: 250, total: 700 }),
        ).not.toHaveProperty("cpuUsedPercent");
        expect(yield* read(1000, { idle: 249, total: 800 })).toHaveProperty(
          "cpuUsedPercent",
          100,
        );
        expect(yield* read(1000, { idle: 350, total: 900 })).toHaveProperty(
          "cpuUsedPercent",
          0,
        );
        expect(
          (yield* readHostStatus(directory, true, cpu)).hostHealth,
        ).not.toHaveProperty("cpuUsedPercent");
        expect(yield* read(1000, { idle: 350, total: 900 })).not.toHaveProperty(
          "cpuUsedPercent",
        );
        expect(yield* read(1000, { idle: 1, total: 2 })).not.toHaveProperty(
          "cpuUsedPercent",
        );
        expect(
          yield* read(1000, { cpuCores: 0, idle: 0, total: 0 }),
        ).not.toHaveProperty("cpuUsedPercent");
        expect(
          yield* read(1000, { idle: 400, total: 1000 }),
        ).not.toHaveProperty("cpuUsedPercent");
      }).pipe(Effect.provide(HostHealthWindow.layer(Ref.get(ticks))));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it.effect(
    "samples the other sensors when statfs fails and uses the Effect clock",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(AT));
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        const { host, hostHealth } = yield* readHostStatus(
          `${directory}/missing`,
          true,
        );
        expect(host).toBeUndefined();
        expect(hostHealth).toMatchObject({
          cpuCores: expect.any(Number),
          observedAt: AT,
        });
        expect(hostHealth).not.toHaveProperty("diskFreePercent");
        expect(
          yield* readHostStatus(`${directory}/missing`),
        ).not.toHaveProperty("hostHealth");
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});

describe("Sessions behind host pressure", () => {
  it.effect(
    "reports CPU over the real window between reads, not the cumulative total",
    () =>
      Effect.gen(function* () {
        const window = makeContributorWindow();
        const first = yield* window(
          [
            { cpuTimeMilliseconds: 600_000, rssBytes: GIB, sessionId: "a" },
            { cpuTimeMilliseconds: 10, rssBytes: 3 * GIB, sessionId: "b" },
          ],
          0,
          ["cpu"],
        );
        expect(first).toEqual([]);
        const second = yield* window(
          [
            { cpuTimeMilliseconds: 600_100, rssBytes: GIB, sessionId: "a" },
            { cpuTimeMilliseconds: 10_010, rssBytes: 3 * GIB, sessionId: "b" },
          ],
          5000,
          ["cpu", "memory"],
        );
        expect(second).toEqual([
          {
            cpuPercent: 200,
            rssBytes: 3 * GIB,
            sampleWindowMs: 5000,
            sessionId: "b",
          },
          {
            cpuPercent: 2,
            rssBytes: GIB,
            sampleWindowMs: 5000,
            sessionId: "a",
          },
        ]);
      }),
  );

  it.effect(
    "ranks by memory, keeps five, and omits CPU on a stale or reset window",
    () =>
      Effect.gen(function* () {
        const window = makeContributorWindow();
        const sessions = Array.from({ length: 7 }, (_, index) => ({
          cpuTimeMilliseconds: 1000,
          rssBytes: (index + 1) * GIB,
          sessionId: `s-${String(index)}`,
        }));
        yield* window(sessions, 0, []);
        const stale = yield* window(sessions, 60_000, ["memory"]);
        expect(stale.map(({ sessionId }) => sessionId)).toEqual([
          "s-6",
          "s-5",
          "s-4",
          "s-3",
          "s-2",
        ]);
        expect(stale.every((item) => item.cpuPercent === undefined)).toBe(true);
        const reset = yield* window(
          [{ cpuTimeMilliseconds: 10, rssBytes: GIB, sessionId: "s-0" }],
          65_000,
          ["cpu"],
        );
        expect(reset).toEqual([]);
      }),
  );

  it("explains CPU and memory pressure, never disk or calm", () => {
    expect(contributorResources()).toEqual([]);
    expect(contributorResources({ level: "ok", resources: [] })).toEqual([]);
    expect(
      contributorResources({ level: "warn", resources: ["disk", "memory"] }),
    ).toEqual(["memory"]);
  });
});
