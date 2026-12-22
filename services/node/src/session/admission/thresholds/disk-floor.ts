import type { HeadroomConfig } from "../../../configuration/index.js";

const BYTES_PER_GIB = 1024 ** 3;

/** The free-disk floor the Node holds a reading against, and the `[node]` key that set it. */
export type DiskFloor = {
  /** The least free share of the state disk, in percent: the unit of a reading and of a refusal. */
  readonly percent: number;
  readonly setting: "node.min_disk_free_gib" | "node.min_disk_free_percent";
};

/**
 * The one free-disk floor: the lower of `min_disk_free_percent` of the disk
 * and `min_disk_free_gib`, so the size decides on a large disk and the percentage
 * on a small one. A size of 0 leaves the percentage alone, and so does a
 * host that gives no usable disk size, which is the stricter of the two
 * answers. Equal floors name the percentage.
 */
export const diskFloorOf = (
  config: Pick<HeadroomConfig, "minimumDiskFreeGib" | "minimumDiskFreePercent">,
  diskTotalBytes: number | undefined,
): DiskFloor => {
  const sized =
    config.minimumDiskFreeGib > 0 &&
    diskTotalBytes !== undefined &&
    Number.isFinite(diskTotalBytes) &&
    diskTotalBytes > 0;
  const size = sized
    ? (config.minimumDiskFreeGib * BYTES_PER_GIB * 100) / diskTotalBytes
    : Number.POSITIVE_INFINITY;
  return size < config.minimumDiskFreePercent
    ? { percent: size, setting: "node.min_disk_free_gib" }
    : {
        percent: config.minimumDiskFreePercent,
        setting: "node.min_disk_free_percent",
      };
};
