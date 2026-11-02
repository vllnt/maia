import { Effect } from "effect";

import type { HeadroomConfig } from "../../configuration/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { HostCapacity, type HostResource } from "./host.js";

type Limit = {
  readonly maximum: boolean;
  readonly required: number;
  readonly resource: HostResource;
  readonly unit: string;
};

const refuse = (limit: Limit, measured: "unavailable" | number) =>
  Effect.logWarning(
    "maia.node.session_admission_refused",
    new Map<string, unknown>([
      ["measured", measured],
      ["required", limit.required],
      ["resource", limit.resource],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        makeNodeRuntimeError(
          "saturated",
          `Host ${limit.resource} headroom refused: measured ${String(measured)} ${limit.unit}; required ${limit.maximum ? "<=" : ">="} ${String(limit.required)} ${limit.unit}.`,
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
    unit: "load/CPU",
  },
  disk: {
    maximum: false,
    required: config.minimumDiskFreePercent,
    resource: "disk",
    unit: "% free",
  },
  memory: {
    maximum: false,
    required: config.minimumMemoryAvailablePercent,
    resource: "memory",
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

/** Fresh facts for every new command, inclusive thresholds, no reservation or retry loop. */
export const requireHostHeadroom = (config: HeadroomConfig) =>
  Effect.gen(function* () {
    if (!config.enabled) return;
    const limits = limitsFor(config);
    const host = yield* HostCapacity;
    const facts = yield* host.read.pipe(
      Effect.catch((error) => refuse(limits[error.resource], "unavailable")),
    );
    yield* Effect.forEach(
      [
        ["cpu", facts.loadPerCpu],
        ["memory", facts.memoryAvailablePercent],
        ["disk", facts.diskFreePercent],
      ] as const,
      ([resource, measured]) =>
        requireResourceHeadroom(limits[resource], measured),
      { discard: true },
    );
  });
