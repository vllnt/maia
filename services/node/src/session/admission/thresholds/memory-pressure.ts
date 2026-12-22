import { Effect, Ref } from "effect";

import type { HeadroomConfig } from "../../../configuration/index.js";

export type MemoryLevel = "ok" | "refuse" | "warn";

/** One change of memory level, as the journal records it. */
export type MemoryCrossing = {
  readonly availablePercent: number;
  readonly level: MemoryLevel;
  readonly previousLevel: MemoryLevel;
  /** The threshold between the two levels: the refuse one when either is `refuse`. */
  readonly thresholdPercent: number;
};

export const memoryLevelOf = (
  config: HeadroomConfig,
  availablePercent: number,
) => {
  if (availablePercent < config.minimumMemoryAvailablePercent) return "refuse";
  return availablePercent < config.warnMemoryAvailablePercent ? "warn" : "ok";
};

/**
 * Reports each change of memory level once, in either direction. The level
 * starts `ok`, so a Node that starts under pressure reports its first reading.
 * An unavailable reading changes nothing: the gate refuses it, but it crosses
 * no threshold.
 */
export const makeMemoryWatch = (
  config: HeadroomConfig,
  report: (crossing: MemoryCrossing) => Effect.Effect<void>,
) =>
  Effect.map(
    Ref.make<MemoryLevel>("ok"),
    (current) => (availablePercent: number) => {
      if (!(availablePercent >= 0 && availablePercent <= 100))
        return Effect.void;
      const level = memoryLevelOf(config, availablePercent);
      return Ref.getAndSet(current, level).pipe(
        Effect.flatMap((previousLevel) =>
          previousLevel === level
            ? Effect.void
            : report({
                availablePercent,
                level,
                previousLevel,
                thresholdPercent:
                  level === "refuse" || previousLevel === "refuse"
                    ? config.minimumMemoryAvailablePercent
                    : config.warnMemoryAvailablePercent,
              }),
        ),
      );
    },
  );
