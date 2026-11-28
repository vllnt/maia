import { describe, expect, it } from "vitest";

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
