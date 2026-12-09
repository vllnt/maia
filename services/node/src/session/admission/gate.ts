import { Effect } from "effect";

import type { HeadroomConfig } from "../../configuration/index.js";
import {
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { diskFloorOf } from "./disk-floor.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  type HostCapacityReading,
  hostFactsOf,
  type HostResource,
} from "./host.js";
import { memoryLevelOf } from "./memory-pressure.js";

type Limit = {
  readonly maximum: boolean;
  readonly required: number;
  readonly resource: HostResource;
  /** The setting that holds the threshold, so a refusal names it. */
  readonly setting: string;
  readonly unit: string;
};

/**
 * The refusal of a reading past its limit, or of one the host could not take:
 * the error a create fails with and a placement read names, with its figures
 * when the host took the reading. The sentence gives the limit to two
 * decimals, as the CLI's table does; `limit` keeps the exact figure.
 */
const refusalOf = (limit: Limit, measured: "unavailable" | number) =>
  makeSaturatedError(
    { host: limit.resource },
    `Host ${limit.resource} headroom refused: measured ${String(measured === "unavailable" ? measured : Math.round(measured * 100) / 100)} ${limit.unit}; required ${limit.maximum ? "<=" : ">="} ${String(Math.round(limit.required * 100) / 100)} ${limit.unit} (${limit.setting}).`,
    measured === "unavailable"
      ? undefined
      : { measured, required: limit.required },
  );

const refuse = (limit: Limit, measured: "unavailable" | number) =>
  Effect.logWarning(
    "maia.node.session_admission_refused",
    new Map<string, unknown>([
      ["measured", measured],
      ["required", limit.required],
      ["resource", limit.resource],
      ["setting", limit.setting],
    ]),
  ).pipe(Effect.andThen(Effect.fail(refusalOf(limit, measured))));

/**
 * The limits of one reading. The disk's is the floor its size gives, so
 * `required` and `setting` are the floor and the key that refuse; with no
 * size, as when the host could not read, the percentage decides.
 */
const limitsFor = (
  config: HeadroomConfig,
  diskTotalBytes?: number,
): Record<HostResource, Limit> => {
  const disk = diskFloorOf(config, diskTotalBytes);
  return {
    cpu: {
      maximum: true,
      required: config.maximumLoadPerCpu,
      resource: "cpu",
      setting: "node.max_load_per_cpu",
      unit: "load/CPU",
    },
    disk: {
      maximum: false,
      required: disk.percent,
      resource: "disk",
      setting: disk.setting,
      unit: "% free",
    },
    memory: {
      maximum: false,
      required: config.minimumMemoryAvailablePercent,
      resource: "memory",
      setting: "node.min_memory_available_percent",
      unit: "% available",
    },
  };
};

export const validHostReading = (resource: HostResource, measured: number) =>
  Number.isFinite(measured) &&
  measured >= 0 &&
  (resource === "cpu" || measured <= 100);

/** The reading that breaks the limit, or none when the resource has headroom. */
const breachOf = (limit: Limit, measured: number) => {
  if (!validHostReading(limit.resource, measured))
    return "unavailable" as const;
  const within = limit.maximum
    ? measured <= limit.required
    : measured >= limit.required;
  return within ? undefined : measured;
};

const requireResourceHeadroom = (limit: Limit, measured: number) => {
  const breach = breachOf(limit, measured);
  return breach === undefined ? Effect.void : refuse(limit, breach);
};

const readingsOf = (facts: HostCapacityFacts) =>
  [
    ["cpu", facts.loadPerCpu],
    ["memory", facts.memoryAvailablePercent],
    ["disk", facts.diskFreePercent],
  ] as const;

type HostCheck = {
  readonly breach: ReturnType<typeof breachOf>;
  readonly resource: HostResource;
};

const aggregatePressure = (
  checks: readonly HostCheck[],
  diskWarning: boolean,
  memoryWarning: boolean,
) => {
  const [first, ...rest] = checks
    .filter(({ breach }) => typeof breach === "number")
    .map(({ resource }) => resource);
  if (first !== undefined)
    return { level: "overloaded", resources: [first, ...rest] } as const;
  if (checks.some(({ breach }) => breach === "unavailable")) return;
  if (diskWarning) return { level: "warn", resources: ["disk"] } as const;
  return memoryWarning
    ? ({ level: "busy", resources: ["memory"] } as const)
    : ({ level: "ok", resources: [] } as const);
};

/** Reserve a warning band of one quarter of the same floor admission uses. */
const diskLevelOf = (limit: Limit, percent: number) => {
  const breach = breachOf(limit, percent);
  if (breach === "unavailable") return;
  if (breach !== undefined) return "overloaded" as const;
  return percent < limit.required * 1.25 ? ("warn" as const) : ("ok" as const);
};

/** Reports observed breaches even on a partial sample. A partial sample cannot establish recovery. */
export const hostVerdictsOf = (
  config: HeadroomConfig,
  reading: HostCapacityReading,
  includeWarnings: boolean,
) => {
  const limits = limitsFor(config, reading.diskTotalBytes);
  const checks = readingsOf(reading).map(([resource, measured]) => ({
    breach: breachOf(limits[resource], measured),
    resource,
  }));
  const diskPressure = includeWarnings
    ? diskLevelOf(limits.disk, reading.diskFreePercent)
    : undefined;
  const pressure = aggregatePressure(
    checks,
    diskPressure === "warn",
    memoryLevelOf(config, reading.memoryAvailablePercent) === "warn",
  );
  return {
    ...(diskPressure === undefined ? {} : { diskPressure }),
    ...(pressure === undefined ? {} : { pressure }),
  };
};

export type HeadroomOptions = {
  /** Sees each memory reading before the thresholds apply, so a caller can report level changes. */
  readonly onMemory?: (availablePercent: number) => Effect.Effect<void>;
  /** The resources whose thresholds can refuse; every resource by default. */
  readonly resources?: readonly HostResource[];
};

/** Fresh facts for every new command, inclusive thresholds, no reservation or retry loop. */
export const requireHostHeadroom = (
  config: HeadroomConfig,
  { onMemory, resources = ["cpu", "memory", "disk"] }: HeadroomOptions = {},
) =>
  Effect.gen(function* () {
    if (!config.enabled) return;
    const host = yield* HostCapacity;
    const facts = yield* host.read.pipe(
      Effect.catch((error) =>
        refuse(limitsFor(config)[error.resource], "unavailable"),
      ),
    );
    const limits = limitsFor(config, facts.diskTotalBytes);
    yield* onMemory?.(facts.memoryAvailablePercent) ?? Effect.void;
    yield* Effect.forEach(
      readingsOf(facts).filter(([resource]) => resources.includes(resource)),
      ([resource, measured]) =>
        requireResourceHeadroom(limits[resource], measured),
      { discard: true },
    );
  });

/** What a Session create finds on the host now, read without a create's effects. */
export type HostPlacement = {
  /** The readings; absent when the host cannot read one of them as a number. */
  readonly facts?: HostCapacityFacts;
  /** The first threshold a reading breaks: the error a create fails with. */
  readonly refusal?: NodeRuntimeError;
};

const placementOf = (
  config: HeadroomConfig,
  reading: HostCapacityReading,
): HostPlacement => {
  const facts = hostFactsOf(reading);
  const limits = limitsFor(config, reading.diskTotalBytes);
  const checked = readingsOf(facts).map(([resource, measured]) => ({
    breach: breachOf(limits[resource], measured),
    limit: limits[resource],
  }));
  const first = config.enabled
    ? checked.find(({ breach }) => breach !== undefined)
    : undefined;
  return {
    ...(checked.some(({ breach }) => breach === "unavailable")
      ? {}
      : { facts }),
    ...(first?.breach === undefined
      ? {}
      : { refusal: refusalOf(first.limit, first.breach) }),
  };
};

/**
 * The check a create passes, as an answer: no log, no memory record and no
 * failure, so a preview that asks writes nothing.
 */
export const peekHostHeadroom = (config: HeadroomConfig) =>
  Effect.gen(function* () {
    const host = yield* HostCapacity;
    return yield* host.read.pipe(
      Effect.map((reading) => placementOf(config, reading)),
      Effect.catch((error) =>
        Effect.succeed<HostPlacement>(
          config.enabled
            ? {
                refusal: refusalOf(
                  limitsFor(config)[error.resource],
                  "unavailable",
                ),
              }
            : {},
        ),
      ),
    );
  });
