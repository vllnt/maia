import { Effect } from "effect";

import type { HeadroomConfig } from "../../configuration/index.js";
import {
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  HostCapacity,
  type HostCapacityFacts,
  type HostResource,
} from "./host.js";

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
 * when the host took the reading.
 */
const refusalOf = (limit: Limit, measured: "unavailable" | number) =>
  makeSaturatedError(
    { host: limit.resource },
    `Host ${limit.resource} headroom refused: measured ${String(measured)} ${limit.unit}; required ${limit.maximum ? "<=" : ">="} ${String(limit.required)} ${limit.unit} (${limit.setting}).`,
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

const limitsFor = (config: HeadroomConfig): Record<HostResource, Limit> => ({
  cpu: {
    maximum: true,
    required: config.maximumLoadPerCpu,
    resource: "cpu",
    setting: "node.max_load_per_cpu",
    unit: "load/CPU",
  },
  disk: {
    maximum: false,
    required: config.minimumDiskFreePercent,
    resource: "disk",
    setting: "node.min_disk_free_percent",
    unit: "% free",
  },
  memory: {
    maximum: false,
    required: config.minimumMemoryAvailablePercent,
    resource: "memory",
    setting: "node.min_memory_available_percent",
    unit: "% available",
  },
});

/** The reading that breaks the limit, or none when the resource has headroom. */
const breachOf = (limit: Limit, measured: number) => {
  const valid =
    Number.isFinite(measured) &&
    measured >= 0 &&
    (limit.resource === "cpu" || measured <= 100);
  if (!valid) return "unavailable" as const;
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
    const limits = limitsFor(config);
    const host = yield* HostCapacity;
    const facts = yield* host.read.pipe(
      Effect.catch((error) => refuse(limits[error.resource], "unavailable")),
    );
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
  facts: HostCapacityFacts,
): HostPlacement => {
  const limits = limitsFor(config);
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
      Effect.map((facts) => placementOf(config, facts)),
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
