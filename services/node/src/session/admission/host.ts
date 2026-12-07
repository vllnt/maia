import { statfs } from "node:fs/promises";
import { cpus, loadavg, totalmem } from "node:os";
import { availableMemory, platform } from "node:process";

import { Context, Data, Effect, FileSystem, Layer } from "effect";

export type HostResource = "cpu" | "disk" | "memory";
export class HostCapacityUnavailable extends Data.TaggedError(
  "HostCapacityUnavailable",
)<{
  readonly resource: HostResource;
}> {}

/** The three readings a client sees. */
export type HostCapacityFacts = {
  readonly diskFreePercent: number;
  readonly loadPerCpu: number;
  readonly memoryAvailablePercent: number;
};

/**
 * The host readings and sizes. Admission uses the state disk size to turn
 * `min_disk_free_gib` into a percentage when the host reports it.
 */
export type HostCapacityReading = HostCapacityFacts & {
  readonly cpuCores?: number;
  readonly diskTotalBytes?: number;
  readonly memoryAvailableBytes?: number;
  readonly memoryTotalBytes?: number;
};

/** The readings of a host reading, without the disk's size, for an answer a client reads. */
export const hostFactsOf = ({
  diskFreePercent,
  loadPerCpu,
  memoryAvailablePercent,
}: HostCapacityReading): HostCapacityFacts => ({
  diskFreePercent,
  loadPerCpu,
  memoryAvailablePercent,
});

/** The free share and the size of a disk from its block counts; a disk with no blocks stays unavailable, never zero. */
export const diskReading = (disk: {
  readonly bavail: bigint;
  readonly blocks: bigint;
  readonly bsize: bigint;
}): Pick<HostCapacityReading, "diskFreePercent" | "diskTotalBytes"> =>
  disk.blocks > 0n
    ? {
        diskFreePercent: (Number(disk.bavail) * 100) / Number(disk.blocks),
        diskTotalBytes: Number(disk.blocks * disk.bsize),
      }
    : { diskFreePercent: Number.NaN };

/** Unknown or impossible memory facts remain unavailable, never zero. */
export const memoryAvailablePercent = (
  total: number,
  available: number,
): number =>
  Number.isFinite(total) &&
  total > 0 &&
  Number.isFinite(available) &&
  available >= 0 &&
  available <= total
    ? (available * 100) / total
    : Number.NaN;

const memoryReading = (total: number, available: number) => ({
  memoryAvailableBytes: available,
  memoryAvailablePercent: memoryAvailablePercent(total, available),
  memoryTotalBytes: total,
});

const linuxMemoryReading = (text: string) =>
  memoryReading(
    Number(/^MemTotal:\s+(\d+)\s+kB$/mu.exec(text)?.[1]) * 1024,
    Number(/^MemAvailable:\s+(\d+)\s+kB$/mu.exec(text)?.[1]) * 1024,
  );

export const linuxMemoryAvailablePercent = (text: string): number =>
  linuxMemoryReading(text).memoryAvailablePercent;

const readLoad = Effect.try({
  catch: () => new HostCapacityUnavailable({ resource: "cpu" }),
  try: () => {
    const cpuCores = cpus().length;
    return { cpuCores, loadPerCpu: (loadavg()[0] ?? Number.NaN) / cpuCores };
  },
});

const readMemory = (fs: FileSystem.FileSystem) => {
  if (platform === "linux")
    return fs.readFileString("/proc/meminfo").pipe(
      Effect.map(linuxMemoryReading),
      Effect.mapError(
        () => new HostCapacityUnavailable({ resource: "memory" }),
      ),
    );
  if (platform === "darwin")
    return Effect.try({
      catch: () => new HostCapacityUnavailable({ resource: "memory" }),
      try: () => memoryReading(totalmem(), availableMemory()),
    });
  return Effect.fail(new HostCapacityUnavailable({ resource: "memory" }));
};

const readDisk = (stateDirectory: string) =>
  Effect.tryPromise({
    catch: () => new HostCapacityUnavailable({ resource: "disk" }),
    try: () => statfs(stateDirectory, { bigint: true }),
  }).pipe(Effect.map(diskReading));

/** Status can report the other sensors even if one read fails. */
export const observeHostCapacity = (stateDirectory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const [cpu, memory, disk] = yield* Effect.all([
      readLoad.pipe(Effect.orElseSucceed(() => ({ loadPerCpu: Number.NaN }))),
      readMemory(fs).pipe(
        Effect.orElseSucceed(() => ({ memoryAvailablePercent: Number.NaN })),
      ),
      readDisk(stateDirectory).pipe(
        Effect.orElseSucceed(() => ({ diskFreePercent: Number.NaN })),
      ),
    ]);
    return { ...cpu, ...memory, ...disk } satisfies HostCapacityReading;
  });

/** Linux MemAvailable; Darwin uses Node's memory available to the process. */
export class HostCapacity extends Context.Service<
  HostCapacity,
  {
    readonly read: Effect.Effect<HostCapacityReading, HostCapacityUnavailable>;
  }
>()("@maiaos/node/session/HostCapacity") {
  static layer = (stateDirectory: string) =>
    Layer.effect(
      HostCapacity,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        return HostCapacity.of({
          read: Effect.gen(function* () {
            const cpu = yield* readLoad;
            const memory = yield* readMemory(fs);
            const disk = yield* readDisk(stateDirectory);
            return { ...cpu, ...memory, ...disk };
          }),
        });
      }),
    );
}
