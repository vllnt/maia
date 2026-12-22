import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { Context, DateTime, Effect, Layer, Ref } from "effect";

import {
  type HeadroomConfig,
  readHeadroomConfig,
} from "../../configuration/index.js";

import { hostVerdictsOf, validHostReading } from "./gate.js";
import {
  type HostCapacityReading,
  hostFactsOf,
  makeHostCpuWindow,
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

type HostHealth = NonNullable<LocalNodeStatusResult["hostHealth"]>;
type Contributor = NonNullable<HostHealth["contributors"]>[number];

/** What `node.status` reads of a contributing Session's own record. */
export type ContributorRecord = Pick<
  Contributor,
  "containment" | "projectId" | "title"
>;

/** A live Session's process usage as its runtime last measured it; an unmeasured value is absent. */
export type SessionUsage = {
  readonly cpuTimeMilliseconds?: number;
  readonly rssBytes?: number;
  readonly sessionId: string;
};

type Measured = Omit<Contributor, keyof ContributorRecord>;
type Reading = { readonly atMs: number; readonly cpuTimeMilliseconds: number };
type Resource = "cpu" | "memory";

const MIN_WINDOW_MS = 1000;
const MAX_WINDOW_MS = 30_000;

const use = (item: Measured, resource: Resource) =>
  (resource === "cpu" ? item.cpuPercent : item.rssBytes) ?? -1;

/** The pressured resources a Session can explain: CPU and memory, never disk. */
export const contributorResources = (
  pressure?: HostHealth["pressure"],
): readonly Resource[] =>
  pressure === undefined || pressure.level === "ok"
    ? []
    : pressure.resources.filter(
        (resource): resource is Resource => resource !== "disk",
      );

/** A Session's memory, and its CPU since its prior reading: none on a first reading, a window outside 1 to 30 seconds, or a counter that went back. */
const measure = (
  { cpuTimeMilliseconds: cpu, rssBytes, sessionId }: SessionUsage,
  prior: Reading | undefined,
  atMs: number,
): Measured => {
  const windowMs = Math.round(atMs - (prior?.atMs ?? atMs));
  const deltaMs = (cpu ?? 0) - (prior?.cpuTimeMilliseconds ?? 0);
  const timed = cpu !== undefined && deltaMs >= 0 && windowMs >= MIN_WINDOW_MS;
  return {
    ...(timed && windowMs <= MAX_WINDOW_MS
      ? {
          cpuPercent: Math.round((deltaMs / windowMs) * 1000) / 10,
          sampleWindowMs: windowMs,
        }
      : {}),
    ...(rssBytes === undefined ? {} : { rssBytes }),
    sessionId,
  };
};

/** The five measured Sessions that use the most of the pressured resources. */
const ranked = (
  measured: readonly Measured[],
  resources: readonly Resource[],
): readonly Measured[] =>
  measured
    .filter((item) => resources.some((resource) => use(item, resource) >= 0))
    .toSorted((a, b) =>
      resources.reduce(
        (order, resource) => order || use(b, resource) - use(a, resource),
        0,
      ),
    )
    .slice(0, 5);

/** The next readings: one under a second old stays, so quick reads still span a window. */
const nextReadings = (
  prior: ReadonlyMap<string, Reading>,
  usages: readonly SessionUsage[],
  atMs: number,
): ReadonlyMap<string, Reading> =>
  new Map(
    usages.flatMap(({ cpuTimeMilliseconds, sessionId }) => {
      const kept = prior.get(sessionId);
      if (cpuTimeMilliseconds === undefined) return [];
      const fresh = kept === undefined || atMs - kept.atMs >= MIN_WINDOW_MS;
      return [
        [sessionId, fresh ? { atMs, cpuTimeMilliseconds } : kept] as const,
      ];
    }),
  );

/**
 * Keeps each live Session's last CPU reading, so a read reports CPU over a
 * real window, never a cumulative total: each call records the readings and
 * returns the Sessions that use the most of the pressured resources.
 */
export const makeContributorWindow = () => {
  const readings = Ref.makeUnsafe<ReadonlyMap<string, Reading>>(new Map());
  return (
    usages: readonly SessionUsage[],
    atMs: number,
    resources: readonly Resource[],
  ) =>
    Ref.modify(readings, (prior) => [
      ranked(
        usages.map((usage) => measure(usage, prior.get(usage.sessionId), atMs)),
        resources,
      ),
      nextReadings(prior, usages, atMs),
    ]);
};

/** The Node API shares these host and Session CPU windows across status requests. */
export class HostHealthWindow extends Context.Service<
  HostHealthWindow,
  {
    readonly contributors: ReturnType<typeof makeContributorWindow>;
    readonly cpu: StatusCpuReading;
  }
>()("@maiaos/node/session/HostHealthWindow") {
  static layer = (ticks?: Parameters<typeof makeHostCpuWindow>[0]) =>
    Layer.effect(
      HostHealthWindow,
      Effect.gen(function* () {
        return {
          contributors: makeContributorWindow(),
          cpu: yield* makeHostCpuWindow(ticks),
        };
      }),
    );
}
