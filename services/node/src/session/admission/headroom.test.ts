import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Ref } from "effect";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig } from "../../configuration/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { makeHeadroom, makeSessionHeadroom } from "./headroom.js";
import { HostCapacity, type HostCapacityFacts } from "./host.js";
import type { MemoryCrossing } from "./memory-pressure.js";

const strictest = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    ["MAIA_NODE_MAX_LOAD_PER_CPU"]: "0",
    ["MAIA_NODE_MIN_DISK_FREE_PERCENT"]: "100",
    ["MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT"]: "100",
  }),
);
const ignore = () => Effect.void;

describe("session headroom check", () => {
  it.effect("admits on an idle host even at the strictest thresholds", () =>
    Effect.gen(function* () {
      const { session } = yield* makeSessionHeadroom("/", "idle", ignore);
      yield* session;
    }).pipe(Effect.provide(strictest)),
  );
  it.effect("refuses as saturated when live facts miss the thresholds", () =>
    Effect.gen(function* () {
      const { session } = yield* makeSessionHeadroom("/", "live", ignore);
      const failure = yield* Effect.flip(session);
      expect(failure.code).toBe("saturated");
    }).pipe(Effect.provide(strictest)),
  );
  it.effect("rejects invalid settings before building the check", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        makeSessionHeadroom("/", "live", ignore),
      );
      expect(failure.code).toBe("configuration_invalid");
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ ["MAIA_NODE_MAX_LOAD_PER_CPU"]: "bad" }),
        ),
      ),
    ),
  );
});

const calm: HostCapacityFacts = {
  diskFreePercent: 50,
  loadPerCpu: 0.1,
  memoryAvailablePercent: 50,
};

/** A host whose memory reading the test sets, and the crossings the guard recorded. */
const fixture = Effect.gen(function* () {
  const facts = yield* Ref.make(calm);
  const crossings = yield* Ref.make<readonly MemoryCrossing[]>([]);
  const checks = yield* makeHeadroom(
    defaultHeadroomConfig,
    Layer.succeed(HostCapacity, { read: Ref.get(facts) }),
    (crossing) => Ref.update(crossings, (all) => [...all, crossing]),
  );
  return {
    checks,
    crossings: Ref.get(crossings),
    setLoad: (loadPerCpu: number) =>
      Ref.update(facts, (current) => ({ ...current, loadPerCpu })),
    setMemory: (memoryAvailablePercent: number) =>
      Ref.update(facts, (current) => ({ ...current, memoryAvailablePercent })),
  };
});

describe("memory pressure guard", () => {
  it.effect(
    "warns, then refuses new work naming the threshold, then recovers: one event per crossing",
    () =>
      Effect.gen(function* () {
        const host = yield* fixture;
        const { memory, session } = host.checks;
        // Every check reads fresh facts; repeated checks at one level add no event.
        yield* Effect.all([session, memory, session, memory]);
        expect(yield* host.crossings).toEqual([]);

        yield* host.setMemory(15);
        yield* Effect.all([session, memory, session, memory]);
        expect(yield* host.crossings).toMatchObject([
          { level: "warn", previousLevel: "ok", thresholdPercent: 20 },
        ]);

        yield* host.setMemory(8);
        yield* Effect.forEach([session, memory], (check) =>
          Effect.gen(function* () {
            const refusal = yield* Effect.flip(check);
            expect(refusal).toMatchObject({
              code: "saturated",
              retryable: true,
            });
            expect(refusal.message).toContain("measured 8 % available");
            expect(refusal.message).toContain(
              "required >= 10 % available (MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT)",
            );
          }),
        );
        yield* Effect.flip(session);
        expect(yield* host.crossings).toHaveLength(2);
        expect((yield* host.crossings)[1]).toEqual({
          availablePercent: 8,
          level: "refuse",
          previousLevel: "warn",
          thresholdPercent: 10,
        });

        yield* host.setMemory(60);
        yield* Effect.all([session, memory]);
        expect(yield* host.crossings).toHaveLength(3);
        expect((yield* host.crossings)[2]).toMatchObject({
          level: "ok",
          previousLevel: "refuse",
          thresholdPercent: 10,
        });
      }),
  );
  it.effect("admits while warning: the warn level never refuses", () =>
    Effect.gen(function* () {
      const host = yield* fixture;
      yield* host.setMemory(10);
      yield* host.checks.session;
      yield* host.checks.memory;
    }),
  );
  it.effect("a busy CPU refuses a Session but never a turn", () =>
    Effect.gen(function* () {
      const host = yield* fixture;
      yield* host.setLoad(3);
      expect((yield* Effect.flip(host.checks.session)).message).toContain(
        "MAIA_NODE_MAX_LOAD_PER_CPU",
      );
      yield* host.checks.memory;
    }),
  );
  it.effect("records a crossing even when the same check refuses on CPU", () =>
    Effect.gen(function* () {
      const host = yield* fixture;
      yield* host.setLoad(3);
      yield* host.setMemory(5);
      yield* Effect.flip(host.checks.session);
      expect(yield* host.crossings).toMatchObject([{ level: "refuse" }]);
    }),
  );
  it.effect("a failed record is logged and never changes the verdict", () =>
    Effect.gen(function* () {
      const { memory } = yield* makeHeadroom(
        defaultHeadroomConfig,
        Layer.succeed(HostCapacity, {
          read: Effect.succeed({ ...calm, memoryAvailablePercent: 15 }),
        }),
        () =>
          Effect.fail(makeNodeRuntimeError("storage_failed", "journal down")),
      );
      yield* memory;
    }),
  );
});
