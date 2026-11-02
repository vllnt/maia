import { it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../../configuration/index.js";

import { requireHostHeadroom } from "./gate.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  HostCapacityUnavailable,
  type HostResource,
} from "./host.js";

const threshold: HostCapacityFacts = {
  diskFreePercent: 10,
  loadPerCpu: 1,
  memoryAvailablePercent: 10,
};
const check = (facts: HostCapacityFacts) =>
  requireHostHeadroom(defaultHeadroomConfig).pipe(
    Effect.provide(
      Layer.succeed(HostCapacity, { read: Effect.succeed(facts) }),
    ),
  );

const lowHeadroom = [
  ["cpu", { ...threshold, loadPerCpu: 1.01 }, "1.01", "<= 1 load/CPU"],
  [
    "memory",
    { ...threshold, memoryAvailablePercent: 9 },
    "9",
    ">= 10 % available",
  ],
  ["disk", { ...threshold, diskFreePercent: 9 }, "9", ">= 10 % free"],
  [
    "memory",
    { ...threshold, memoryAvailablePercent: 0 },
    "0",
    ">= 10 % available",
  ],
  ["disk", { ...threshold, diskFreePercent: 0 }, "0", ">= 10 % free"],
] as const;

describe("host headroom admission", () => {
  lowHeadroom.forEach(([resource, facts, measured, required]) => {
    it.effect(`refuses low ${resource} with measured and required values`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(check(facts));
        expect(error).toMatchObject({ code: "saturated", retryable: true });
        expect(error.message).toContain(
          `Host ${resource} headroom refused: measured ${measured}`,
        );
        expect(error.message).toContain(`required ${required}`);
      }),
    );
  });
  it.effect("passes at every exact threshold", () => check(threshold));
  it.effect("applies configured thresholds", () =>
    Effect.gen(function* () {
      const error = yield* requireHostHeadroom({
        ...defaultHeadroomConfig,
        minimumDiskFreePercent: 20,
      }).pipe(
        Effect.provide(
          Layer.succeed(HostCapacity, { read: Effect.succeed(threshold) }),
        ),
        Effect.flip,
      );
      expect(error.message).toContain("required >= 20 % free");
    }),
  );
  it.effect("disabled admission never reads host facts", () =>
    requireHostHeadroom({ ...defaultHeadroomConfig, enabled: false }).pipe(
      Effect.provide(
        Layer.succeed(HostCapacity, {
          read: Effect.die("Disabled gate read host facts."),
        }),
      ),
    ),
  );
  it.effect("samples the fake Layer for each command deterministically", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const samples = yield* Ref.make(threshold);
      const layer = Layer.succeed(HostCapacity, {
        read: Ref.update(reads, (n) => n + 1).pipe(
          Effect.andThen(Ref.get(samples)),
        ),
      });
      const admit = requireHostHeadroom(defaultHeadroomConfig).pipe(
        Effect.provide(layer),
      );
      yield* admit;
      yield* Ref.set(samples, { ...threshold, loadPerCpu: 2 });
      expect(yield* Effect.flip(admit)).toMatchObject({ code: "saturated" });
      yield* Ref.set(samples, threshold);
      yield* admit;
      expect(yield* Ref.get(reads)).toBe(3);
    }),
  );
  (
    ["cpu", "memory", "disk"] as const satisfies readonly HostResource[]
  ).forEach((resource) => {
    it.effect(`fails closed on unavailable ${resource}`, () =>
      Effect.gen(function* () {
        const error = yield* requireHostHeadroom(defaultHeadroomConfig).pipe(
          Effect.provide(
            Layer.succeed(HostCapacity, {
              read: Effect.fail(new HostCapacityUnavailable({ resource })),
            }),
          ),
          Effect.flip,
        );
        expect(error.code).toBe("saturated");
        expect(error.message).toContain(
          `Host ${resource} headroom refused: measured unavailable`,
        );
        expect(error.message).toContain("required");
      }),
    );
  });
  [
    { ...threshold, loadPerCpu: Number.NaN },
    { ...threshold, loadPerCpu: -1 },
    { ...threshold, memoryAvailablePercent: Number.POSITIVE_INFINITY },
    { ...threshold, memoryAvailablePercent: 101 },
    { ...threshold, diskFreePercent: -1 },
  ].forEach((facts) => {
    it.effect(`refuses invalid facts ${JSON.stringify(facts)}`, () =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(check(facts))).message).toContain(
          "measured unavailable",
        );
      }),
    );
  });
});
