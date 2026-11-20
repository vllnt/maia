import { Config, Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

export const defaultHeadroomConfig = {
  enabled: true,
  maximumLoadPerCpu: 1,
  minimumDiskFreePercent: 10,
  minimumMemoryAvailablePercent: 10,
  warnMemoryAvailablePercent: 20,
} as const;

export type HeadroomConfig = {
  readonly enabled: boolean;
  readonly maximumLoadPerCpu: number;
  readonly minimumDiskFreePercent: number;
  /** Below this the Node refuses new work. */
  readonly minimumMemoryAvailablePercent: number;
  /** Below this the Node reports a warning and keeps admitting; at or under the refuse threshold the warning never shows. */
  readonly warnMemoryAvailablePercent: number;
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

const readEnabled = Config.Boolean("MAIA_NODE_HEADROOM_ENABLED").pipe(
  Config.withDefault(true),
  Effect.mapError(() =>
    makeNodeRuntimeError(
      "configuration_invalid",
      "MAIA_NODE_HEADROOM_ENABLED must be a boolean.",
    ),
  ),
);

export const readHeadroomConfig = Effect.gen(function* () {
  return {
    enabled: yield* readEnabled,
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
    warnMemoryAvailablePercent: yield* threshold(
      "MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT",
      20,
      100,
    ),
  } satisfies HeadroomConfig;
});
