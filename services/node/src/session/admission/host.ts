import { statfs } from "node:fs/promises";
import { cpus, loadavg, totalmem } from "node:os";
import { availableMemory, platform } from "node:process";

import {
  Clock,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  SynchronizedRef,
} from "effect";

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
  readonly cpuUsedPercent?: number | undefined;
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

const readCpu = Effect.try({
  catch: () => new HostCapacityUnavailable({ resource: "cpu" }),
  try: () => {
    const cores = cpus();
    return { cores, loadPerCpu: (loadavg()[0] ?? Number.NaN) / cores.length };
  },
});

const readLoad = readCpu.pipe(
  Effect.map(({ cores, loadPerCpu }) => ({
    cpuCores: cores.length,
    loadPerCpu,
  })),
);

const readTicks = readCpu.pipe(
  Effect.map(({ cores, loadPerCpu }) => {
    const { idle, total } = cores.reduce(
      (sum, { times }) => ({
        idle: sum.idle + times.idle,
        total:
          sum.total +
          times.idle +
          times.user +
          times.nice +
          times.sys +
          times.irq,
      }),
      { idle: 0, total: 0 },
    );
    return { cpuCores: cores.length, idle, loadPerCpu, total };
  }),
);

type CpuBaseline = {
  readonly at: number;
  readonly cpuCores: number;
  readonly idle: number;
  readonly total: number;
  readonly used?: number | undefined;
};

const busyPercent = (idle: number, total: number) =>
  total > 0 && Number.isFinite(total) && Number.isFinite(idle)
    ? Math.max(0, Math.min(100, (1 - idle / total) * 100))
    : undefined;

/** One host-wide baseline. Quick reads share its percentage until another second has elapsed. */
export const makeHostCpuWindow = (ticks = readTicks) =>
  Effect.gen(function* () {
    const empty = Option.none<CpuBaseline>();
    const baseline = yield* SynchronizedRef.make(empty);
    return SynchronizedRef.modifyEffect(baseline, (previous) =>
      Effect.gen(function* () {
        const sample = yield* ticks.pipe(Effect.catch(() => Effect.undefined));
        if (sample === undefined)
          return [{ loadPerCpu: Number.NaN }, empty] as const;
        const { cpuCores, idle, loadPerCpu, total } = sample;
        const load = { cpuCores, loadPerCpu };
        if (cpuCores === 0) return [load, empty] as const;
        const at = yield* Clock.currentTimeMillis;
        const prior = Option.getOrUndefined(previous);
        const elapsed = prior?.cpuCores === cpuCores ? at - prior.at : -1;
        if (prior !== undefined && elapsed >= 0 && elapsed < 1000)
          return [{ ...load, cpuUsedPercent: prior.used }, previous] as const;
        const used =
          prior !== undefined && elapsed >= 1000 && elapsed <= 60_000
            ? busyPercent(idle - prior.idle, total - prior.total)
            : undefined;
        return [
          { ...load, cpuUsedPercent: used },
          Option.some({ at, cpuCores, idle, total, used }),
        ] as const;
      }),
    );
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

export type StatusCpuReading = Effect.Effect<
  Pick<HostCapacityReading, "cpuCores" | "cpuUsedPercent" | "loadPerCpu">,
  HostCapacityUnavailable
>;

/** Status can report the other sensors even if one read fails. */
export const observeHostCapacity = (
  stateDirectory: string,
  cpuReading: StatusCpuReading = readLoad,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const [cpu, memory, disk] = yield* Effect.all([
      cpuReading.pipe(Effect.orElseSucceed(() => ({ loadPerCpu: Number.NaN }))),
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
