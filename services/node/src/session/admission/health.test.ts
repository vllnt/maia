import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../../configuration/index.js";

import { hostStatusOf, readHostStatus } from "./health.js";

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
