import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import {
  type HeadroomConfig,
  readHeadroomConfig,
} from "../../configuration/index.js";

import { hostVerdictsOf, validHostReading } from "./gate.js";
import {
  type HostCapacityReading,
  hostFactsOf,
  observeHostCapacity,
  type StatusCpuReading,
} from "./host.js";

const positive = (bytes: number | undefined): bytes is number =>
  bytes !== undefined && Number.isFinite(bytes) && bytes > 0;
const gib = (bytes: number) => bytes / 1024 ** 3;

const hostSizes = (
  {
    cpuCores,
    cpuUsedPercent,
    diskFreePercent,
    diskTotalBytes,
    memoryAvailableBytes,
    memoryTotalBytes,
  }: HostCapacityReading,
  disk: boolean,
  memory: boolean,
) => ({
  ...(positive(cpuCores) && Number.isInteger(cpuCores) ? { cpuCores } : {}),
  ...(cpuUsedPercent === undefined ? {} : { cpuUsedPercent }),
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
  {
    includeWarnings = true,
    observedAt,
  }: {
    readonly includeWarnings?: boolean;
    readonly observedAt: string;
  },
): Pick<LocalNodeStatusResult, "host" | "hostHealth"> => {
  const { diskFreePercent, loadPerCpu, memoryAvailablePercent } = reading;
  const cpu = validHostReading("cpu", loadPerCpu);
  const disk = validHostReading("disk", diskFreePercent);
  const memory = validHostReading("memory", memoryAvailablePercent);
  const verdicts = hostVerdictsOf(config, reading, includeWarnings);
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
      ...verdicts,
    },
  };
};

export const readHostStatus = (
  stateDirectory: string,
  hostHealthDetail?: "pressure" | true,
  cpu?: StatusCpuReading,
) =>
  Effect.gen(function* () {
    const config = yield* readHeadroomConfig;
    const reading = yield* observeHostCapacity(
      stateDirectory,
      hostHealthDetail === "pressure" ? cpu : undefined,
    );
    const status = hostStatusOf(config, reading, {
      includeWarnings: hostHealthDetail === "pressure",
      observedAt: DateTime.formatIso(yield* DateTime.now),
    });
    return hostHealthDetail === undefined
      ? { ...(status.host === undefined ? {} : { host: status.host }) }
      : status;
  });
