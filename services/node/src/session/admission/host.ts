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

export type HostCapacityFacts = {
  readonly diskFreePercent: number;
  readonly loadPerCpu: number;
  readonly memoryAvailablePercent: number;
};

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

export const linuxMemoryAvailablePercent = (text: string): number =>
  memoryAvailablePercent(
    Number(/^MemTotal:\s+(\d+)\s+kB$/mu.exec(text)?.[1]),
    Number(/^MemAvailable:\s+(\d+)\s+kB$/mu.exec(text)?.[1]),
  );

const readLoad = Effect.try({
  catch: () => new HostCapacityUnavailable({ resource: "cpu" }),
  try: () => (loadavg()[0] ?? Number.NaN) / cpus().length,
});

const readMemory = (fs: FileSystem.FileSystem) => {
  if (platform === "linux")
    return fs.readFileString("/proc/meminfo").pipe(
      Effect.map(linuxMemoryAvailablePercent),
      Effect.mapError(
        () => new HostCapacityUnavailable({ resource: "memory" }),
      ),
    );
  if (platform === "darwin")
    return Effect.try({
      catch: () => new HostCapacityUnavailable({ resource: "memory" }),
      try: () => memoryAvailablePercent(totalmem(), availableMemory()),
    });
  return Effect.fail(new HostCapacityUnavailable({ resource: "memory" }));
};

const readDisk = (stateDirectory: string) =>
  Effect.tryPromise({
    catch: () => new HostCapacityUnavailable({ resource: "disk" }),
    try: () => statfs(stateDirectory, { bigint: true }),
  }).pipe(
    Effect.map((disk) =>
      disk.blocks > 0n
        ? (Number(disk.bavail) * 100) / Number(disk.blocks)
        : Number.NaN,
    ),
  );

/** Linux MemAvailable; Darwin uses Node's memory available to the process. */
export class HostCapacity extends Context.Service<
  HostCapacity,
  {
    readonly read: Effect.Effect<HostCapacityFacts, HostCapacityUnavailable>;
  }
>()("@maiaos/node/session/HostCapacity") {
  static layer = (stateDirectory: string) =>
    Layer.effect(
      HostCapacity,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        return HostCapacity.of({
          read: Effect.gen(function* () {
            const loadPerCpu = yield* readLoad;
            const memoryAvailablePercent = yield* readMemory(fs);
            const diskFreePercent = yield* readDisk(stateDirectory);
            return { diskFreePercent, loadPerCpu, memoryAvailablePercent };
          }),
        });
      }),
    );
}
