import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import {
  type HeadroomConfig,
  readHeadroomConfig,
} from "../../configuration/index.js";

import { hostPressureOf, validHostReading } from "./gate.js";
import {
  type HostCapacityReading,
  hostFactsOf,
  observeHostCapacity,
} from "./host.js";

const positive = (bytes: number | undefined): bytes is number =>
  bytes !== undefined && Number.isFinite(bytes) && bytes > 0;
const gib = (bytes: number) => bytes / 1024 ** 3;

const hostSizes = (
  {
    cpuCores,
    diskFreePercent,
    diskTotalBytes,
    memoryAvailableBytes,
    memoryTotalBytes,
  }: HostCapacityReading,
  disk: boolean,
  memory: boolean,
) => ({
  ...(cpuCores !== undefined && Number.isInteger(cpuCores) && cpuCores > 0
    ? { cpuCores }
    : {}),
  ...(positive(diskTotalBytes)
    ? {
        diskTotalGib: gib(diskTotalBytes),
        ...(disk
          ? { diskFreeGib: (gib(diskTotalBytes) * diskFreePercent) / 100 }
          : {}),
      }
    : {}),
  ...(positive(memoryTotalBytes)
    ? { memoryTotalGib: gib(memoryTotalBytes) }
    : {}),
  ...(memory && memoryAvailableBytes !== undefined
    ? { memoryAvailableGib: gib(memoryAvailableBytes) }
    : {}),
});

export const hostStatusOf = (
  config: HeadroomConfig,
  reading: HostCapacityReading,
  observedAt: string,
): Pick<LocalNodeStatusResult, "host" | "hostHealth"> => {
  const { diskFreePercent, loadPerCpu, memoryAvailablePercent } = reading;
  const cpu = validHostReading("cpu", loadPerCpu);
  const disk = validHostReading("disk", diskFreePercent);
  const memory = validHostReading("memory", memoryAvailablePercent);
  const pressure = hostPressureOf(config, reading);
  return {
    ...(cpu && disk && memory
      ? { host: { ...hostFactsOf(reading), observedAt } }
      : {}),
    hostHealth: {
      ...hostSizes(reading, disk, memory),
      ...(cpu ? { loadPerCpu } : {}),
      ...(disk ? { diskFreePercent } : {}),
      ...(memory ? { memoryAvailablePercent } : {}),
      observedAt,
      ...(pressure === undefined ? {} : { pressure }),
    },
  };
};

export const readHostStatus = (
  stateDirectory: string,
  includeHostHealth: boolean,
) =>
  Effect.gen(function* () {
    const config = yield* readHeadroomConfig;
    const reading = yield* observeHostCapacity(stateDirectory);
    const status = hostStatusOf(
      config,
      reading,
      DateTime.formatIso(yield* DateTime.now),
    );
    return includeHostHealth
      ? status
      : { ...(status.host === undefined ? {} : { host: status.host }) };
  });
