import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../../../configuration/index.js";

import { makeMemoryWatch, type MemoryCrossing } from "./memory-pressure.js";

/** Feeds the readings in order and returns every crossing the watch reported. */
const crossingsOf = (readings: readonly number[]) =>
  Effect.gen(function* () {
    const crossings = yield* Ref.make<readonly MemoryCrossing[]>([]);
    const observe = yield* makeMemoryWatch(defaultHeadroomConfig, (crossing) =>
      Ref.update(crossings, (all) => [...all, crossing]),
    );
    yield* Effect.forEach(readings, observe, { discard: true });
    return yield* Ref.get(crossings);
  });

describe("memory level watch", () => {
  it.effect("reports nothing while the level holds", () =>
    Effect.gen(function* () {
      expect(yield* crossingsOf([80, 50, 20, 100])).toEqual([]);
    }),
  );
  it.effect("reports a level change once, not once per reading", () =>
    Effect.gen(function* () {
      expect(yield* crossingsOf([19, 12, 10, 19.9])).toHaveLength(1);
    }),
  );
  it.effect("reports one crossing for each threshold, down and up", () =>
    Effect.gen(function* () {
      expect(yield* crossingsOf([50, 19, 15, 9, 5, 12, 25, 30])).toEqual([
        {
          availablePercent: 19,
          level: "warn",
          previousLevel: "ok",
          thresholdPercent: 20,
        },
        {
          availablePercent: 9,
          level: "refuse",
          previousLevel: "warn",
          thresholdPercent: 10,
        },
        {
          availablePercent: 12,
          level: "warn",
          previousLevel: "refuse",
          thresholdPercent: 10,
        },
        {
          availablePercent: 25,
          level: "ok",
          previousLevel: "warn",
          thresholdPercent: 20,
        },
      ]);
    }),
  );
  it.effect(
    "names the refuse threshold when a reading skips the warn band",
    () =>
      Effect.gen(function* () {
        expect(yield* crossingsOf([50, 3, 60])).toMatchObject([
          { level: "refuse", previousLevel: "ok", thresholdPercent: 10 },
          { level: "ok", previousLevel: "refuse", thresholdPercent: 10 },
        ]);
      }),
  );
  it.effect("treats a reading on a threshold as the healthier level", () =>
    Effect.gen(function* () {
      expect(yield* crossingsOf([20, 10])).toMatchObject([
        { availablePercent: 10, level: "warn", previousLevel: "ok" },
      ]);
    }),
  );
  it.effect(
    "reports a Node that starts under pressure on its first reading",
    () =>
      Effect.gen(function* () {
        expect(yield* crossingsOf([4])).toMatchObject([
          { level: "refuse", previousLevel: "ok" },
        ]);
      }),
  );
  it.effect("ignores an unavailable reading: it is not a crossing", () =>
    Effect.gen(function* () {
      const unavailable = [
        Number.NaN,
        -1,
        101,
        Number.POSITIVE_INFINITY,
      ] as const;
      expect(yield* crossingsOf([5, ...unavailable, 5])).toHaveLength(1);
      expect(yield* crossingsOf([...unavailable])).toEqual([]);
    }),
  );
  it.effect("reports a level change once when readings race", () =>
    Effect.gen(function* () {
      const reported = yield* Ref.make(0);
      const observe = yield* makeMemoryWatch(defaultHeadroomConfig, () =>
        Ref.update(reported, (count) => count + 1),
      );
      yield* Effect.forEach(
        Array.from({ length: 50 }, () => 5),
        observe,
        { concurrency: "unbounded", discard: true },
      );
      expect(yield* Ref.get(reported)).toBe(1);
    }),
  );
});
