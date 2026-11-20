import { Effect } from "effect";

import type { HeadroomConfig } from "../../configuration/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { HostCapacity, type HostResource } from "./host.js";

type Limit = {
  readonly maximum: boolean;
  readonly required: number;
  readonly resource: HostResource;
  /** The setting that holds the threshold, so a refusal names it. */
  readonly setting: string;
  readonly unit: string;
};

const refuse = (limit: Limit, measured: "unavailable" | number) =>
  Effect.logWarning(
    "maia.node.session_admission_refused",
    new Map<string, unknown>([
      ["measured", measured],
      ["required", limit.required],
      ["resource", limit.resource],
      ["setting", limit.setting],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          `Host ${limit.resource} headroom refused: measured ${String(measured)} ${limit.unit}; required ${limit.maximum ? "<=" : ">="} ${String(limit.required)} ${limit.unit} (${limit.setting}).`,
          true,
        ),
      ),
    ),
  );

const limitsFor = (config: HeadroomConfig): Record<HostResource, Limit> => ({
  cpu: {
    maximum: true,
    required: config.maximumLoadPerCpu,
    resource: "cpu",
    setting: "MAIA_NODE_MAX_LOAD_PER_CPU",
    unit: "load/CPU",
  },
  disk: {
    maximum: false,
    required: config.minimumDiskFreePercent,
    resource: "disk",
    setting: "MAIA_NODE_MIN_DISK_FREE_PERCENT",
    unit: "% free",
  },
  memory: {
    maximum: false,
    required: config.minimumMemoryAvailablePercent,
    resource: "memory",
    setting: "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
    unit: "% available",
  },
});

const requireResourceHeadroom = (limit: Limit, measured: number) => {
  const valid =
    Number.isFinite(measured) &&
    measured >= 0 &&
    (limit.resource === "cpu" || measured <= 100);
  return valid &&
    (limit.maximum ? measured <= limit.required : measured >= limit.required)
    ? Effect.void
    : refuse(limit, valid ? measured : "unavailable");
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
    const limits = limitsFor(config);
    const host = yield* HostCapacity;
    const facts = yield* host.read.pipe(
      Effect.catch((error) => refuse(limits[error.resource], "unavailable")),
    );
    yield* onMemory?.(facts.memoryAvailablePercent) ?? Effect.void;
    yield* Effect.forEach(
      (
        [
          ["cpu", facts.loadPerCpu],
          ["memory", facts.memoryAvailablePercent],
          ["disk", facts.diskFreePercent],
        ] as const
      ).filter(([resource]) => resources.includes(resource)),
      ([resource, measured]) =>
        requireResourceHeadroom(limits[resource], measured),
      { discard: true },
    );
  });
