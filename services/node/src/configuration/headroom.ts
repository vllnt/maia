import { Config, Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

export const defaultHeadroomConfig = {
  enabled: true,
  maximumLoadPerCpu: 1,
  minimumDiskFreePercent: 10,
  minimumMemoryAvailablePercent: 10,
} as const;

export type HeadroomConfig = {
  readonly enabled: boolean;
  readonly maximumLoadPerCpu: number;
  readonly minimumDiskFreePercent: number;
  readonly minimumMemoryAvailablePercent: number;
};

const threshold = (name: string, fallback: number, maximum: number) =>
  Config.Number(name).pipe(
    Config.withDefault(fallback),
    Effect.flatMap((value) =>
      Number.isFinite(value) && value >= 0 && value <= maximum
        ? Effect.succeed(value)
        : Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              `${name} is out of range.`,
            ),
          ),
    ),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        `${name} must be a finite number from 0 to ${String(maximum)}.`,
      ),
    ),
  );

export const readHeadroomConfig = Effect.gen(function* () {
  return {
    enabled: yield* Config.Boolean("MAIA_NODE_HEADROOM_ENABLED").pipe(
      Config.withDefault(true),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "configuration_invalid",
          "MAIA_NODE_HEADROOM_ENABLED must be a boolean.",
        ),
      ),
    ),
    maximumLoadPerCpu: yield* threshold(
      "MAIA_NODE_MAX_LOAD_PER_CPU",
      1,
      Number.MAX_VALUE,
    ),
    minimumDiskFreePercent: yield* threshold(
      "MAIA_NODE_MIN_DISK_FREE_PERCENT",
      10,
      100,
    ),
    minimumMemoryAvailablePercent: yield* threshold(
      "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
      10,
      100,
    ),
  } satisfies HeadroomConfig;
});
