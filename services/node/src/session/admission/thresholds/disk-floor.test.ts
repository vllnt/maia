import { it } from "@effect/vitest";
import { Effect, Layer, Logger } from "effect";
import { describe, expect } from "vitest";

import {
  defaultHeadroomConfig,
  type HeadroomConfig,
} from "../../../configuration/index.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  requireHostHeadroom,
} from "../index.js";

import { diskFloorOf } from "./disk-floor.js";

const GIB = 1024 ** 3;
const GB = 1e9;
const PERCENT = "node.min_disk_free_percent";
const SIZE = "node.min_disk_free_gib";
const defaults = { minimumDiskFreeGib: 10, minimumDiskFreePercent: 10 };

describe("the free-disk floor", () => {
  it("is the percentage on a small disk, where it is the lower of the two", () => {
    expect(diskFloorOf(defaults, 40 * GB)).toEqual({
      percent: 10,
      setting: PERCENT,
    });
  });

  it("is the size on a large disk, as a percentage of that disk", () => {
    expect(diskFloorOf(defaults, 400 * GIB)).toEqual({
      percent: 2.5,
      setting: SIZE,
    });
    expect(diskFloorOf(defaults, 460 * GB)).toEqual({
      percent: (10 * 1024 * 1024 * 1024 * 100) / 460_000_000_000,
      setting: SIZE,
    });
  });

  it("counts the size in GiB of 1024 MiB, not in decimal gigabytes", () => {
    const { percent } = diskFloorOf(defaults, 460 * GB);
    expect((percent * 460 * GB) / 100).toBeCloseTo(10_737_418_240, 0);
  });

  it("is the percentage alone when the size is 0", () => {
    expect(
      diskFloorOf({ ...defaults, minimumDiskFreeGib: 0 }, 460 * GB),
    ).toEqual({ percent: 10, setting: PERCENT });
  });

  it("is no floor when the percentage is 0, whatever the size", () => {
    expect(
      diskFloorOf({ ...defaults, minimumDiskFreePercent: 0 }, 460 * GB),
    ).toEqual({ percent: 0, setting: PERCENT });
    expect(
      diskFloorOf({ minimumDiskFreeGib: 0, minimumDiskFreePercent: 0 }, 1),
    ).toEqual({ percent: 0, setting: PERCENT });
  });

  it("is the size alone when the percentage is 100", () => {
    expect(
      diskFloorOf({ ...defaults, minimumDiskFreePercent: 100 }, 20 * GIB),
    ).toEqual({ percent: 50, setting: SIZE });
  });

  it("names the percentage when the two floors are equal", () => {
    expect(diskFloorOf(defaults, 100 * GIB)).toEqual({
      percent: 10,
      setting: PERCENT,
    });
  });

  it("is the percentage on a disk smaller than the size", () => {
    expect(diskFloorOf(defaults, 5 * GIB)).toEqual({
      percent: 10,
      setting: PERCENT,
    });
  });

  it("is the percentage alone when the host gives no usable disk size", () => {
    [
      undefined,
      Number.NaN,
      0,
      -1,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ].forEach((total) => {
      expect(diskFloorOf(defaults, total), String(total)).toEqual({
        percent: 10,
        setting: PERCENT,
      });
    });
  });
});

/** Every reading at its default limit, which admission still admits. */
const threshold: HostCapacityFacts = {
  diskFreePercent: 10,
  loadPerCpu: 1,
  memoryAvailablePercent: 10,
};
type DiskReading = HostCapacityFacts & { readonly diskTotalBytes?: number };
/** A host that reads a disk of this size with this much free, and headroom everywhere else. */
const disk = (totalBytes: number, freeBytes: number): DiskReading => ({
  ...threshold,
  diskFreePercent: (freeBytes * 100) / totalBytes,
  diskTotalBytes: totalBytes,
});
const checkWith = (config: HeadroomConfig, facts: DiskReading) =>
  requireHostHeadroom(config).pipe(
    Effect.provide(
      Layer.succeed(HostCapacity, { read: Effect.succeed(facts) }),
    ),
  );
const check = (facts: DiskReading) => checkWith(defaultHeadroomConfig, facts);

describe("the free-disk floor at admission", () => {
  it.effect("admits a 460 GB disk with 40 GB free under the defaults", () =>
    check(disk(460 * GB, 40 * GB)),
  );
  it.effect(
    "refuses a 460 GB disk with 9 GiB free, naming the size key and the floor it applied",
    () =>
      Effect.gen(function* () {
        const required = (10 * GIB * 100) / (460 * GB);
        const error = yield* Effect.flip(check(disk(460 * GB, 9 * GIB)));
        expect(error).toMatchObject({
          code: "saturated",
          limit: { measured: (9 * GIB * 100) / (460 * GB), required },
          resource: "disk",
          retryable: true,
          saturation: "host",
        });
        expect(required).toBeCloseTo(2.3342, 4);
        expect(error.message).toContain(
          "required >= 2.33 % free (node.min_disk_free_gib).",
        );
        expect(error.message).not.toContain("node.min_disk_free_percent");
      }),
  );
  it.effect(
    "refuses a 40 GB disk with 3 GB free, naming the percentage key",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(check(disk(40 * GB, 3 * GB)));
        expect(error).toMatchObject({
          limit: { measured: 7.5, required: 10 },
          resource: "disk",
          saturation: "host",
        });
        expect(error.message).toContain(
          "required >= 10 % free (node.min_disk_free_percent).",
        );
        expect(error.message).not.toContain("node.min_disk_free_gib");
      }),
  );
  it.effect(
    "admits free space equal to the size floor and refuses one byte less",
    () =>
      Effect.gen(function* () {
        yield* check(disk(400 * GIB, 10 * GIB));
        const error = yield* Effect.flip(check(disk(400 * GIB, 10 * GIB - 1)));
        expect(error.limit?.required).toBe(2.5);
        expect(error.message).toContain("(node.min_disk_free_gib).");
      }),
  );
  it.effect("holds the percentage alone when the size floor is 0", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        checkWith(
          { ...defaultHeadroomConfig, minimumDiskFreeGib: 0 },
          disk(460 * GB, 40 * GB),
        ),
      );
      expect(error.limit).toEqual({
        measured: (40 * GB * 100) / (460 * GB),
        required: 10,
      });
      expect(error.message).toContain("(node.min_disk_free_percent).");
    }),
  );
  it.effect("holds no floor when the percentage is 0, whatever the size", () =>
    checkWith(
      { ...defaultHeadroomConfig, minimumDiskFreePercent: 0 },
      disk(460 * GB, 0),
    ),
  );
  it.effect("applies a configured size", () =>
    Effect.gen(function* () {
      const config = { ...defaultHeadroomConfig, minimumDiskFreeGib: 20 };
      yield* checkWith(config, disk(400 * GIB, 20 * GIB));
      const error = yield* Effect.flip(
        checkWith(config, disk(400 * GIB, 19 * GIB)),
      );
      expect(error.limit).toEqual({ measured: 4.75, required: 5 });
    }),
  );
  it.effect(
    "holds the percentage when the host gives no usable disk size",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          check({ ...disk(460 * GB, 40 * GB), diskTotalBytes: Number.NaN }),
        );
        expect(error.limit?.required).toBe(10);
        expect(error.message).toContain("(node.min_disk_free_percent).");
      }),
  );
  it.effect("logs the key that decided and the floor it applied", () =>
    Effect.gen(function* () {
      const logged: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        logged.push(message);
      });
      yield* Effect.flip(check(disk(400 * GIB, 9 * GIB))).pipe(
        Effect.provide(Logger.layer([logger])),
      );
      expect(logged.flat().find((part) => part instanceof Map)).toEqual(
        new Map<string, unknown>([
          ["measured", 2.25],
          ["required", 2.5],
          ["resource", "disk"],
          ["setting", "node.min_disk_free_gib"],
        ]),
      );
    }),
  );
});
