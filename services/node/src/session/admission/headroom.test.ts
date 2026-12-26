import { it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";
import { describe, expect } from "vitest";

import {
  defaultHeadroomConfig,
  type HeadroomConfig,
  readHeadroomConfig,
} from "../../configuration/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import { idleHostCapacity } from "../../testing/executor-node/index.js";

import { makeHeadroom, makeSessionHeadroom } from "./headroom.js";
import { HostCapacity, type HostCapacityFacts } from "./host.js";
import type { MemoryCrossing } from "./thresholds/index.js";

const strictest = Layer.succeed(CurrentNodeSettings, {
  ...defaultNodeSettings,
  maxLoadPerCpu: 0,
  minDiskFreePercent: 100,
  minMemoryAvailablePercent: 100,
});
const ignore = () => Effect.void;

describe("session headroom check", () => {
  it.effect("admits on an idle host even at the strictest thresholds", () =>
    Effect.gen(function* () {
      const { session } = yield* makeSessionHeadroom(
        "/",
        idleHostCapacity,
        ignore,
      );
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
});

/** A 460 GB disk with the given bytes free, on a host that is idle otherwise. */
const large = (freeBytes: number) =>
  Layer.succeed(HostCapacity, {
    read: Effect.succeed({
      diskFreePercent: (freeBytes * 100) / 460e9,
      diskTotalBytes: 460e9,
      loadPerCpu: 0,
      memoryAvailablePercent: 100,
    }),
  });
const sessionOn = (
  host: Layer.Layer<HostCapacity>,
  settings: Partial<typeof defaultNodeSettings>,
) =>
  Effect.gen(function* () {
    const { session } = yield* makeSessionHeadroom("/", host, ignore);
    return yield* session;
  }).pipe(
    Effect.provide(
      Layer.succeed(CurrentNodeSettings, {
        ...defaultNodeSettings,
        ...settings,
      }),
    ),
  );

describe("the free-disk floor of [node] at a Session's admission", () => {
  it.effect("admits 40 GB free of 460 GB under the default settings", () =>
    sessionOn(large(40e9), {}),
  );
  it.effect("refuses under min_disk_free_gib, and names it", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        sessionOn(large(40e9), { minDiskFreeGib: 38 }),
      );
      expect(failure).toMatchObject({ resource: "disk", saturation: "host" });
      expect(failure.message).toContain("(node.min_disk_free_gib).");
      yield* sessionOn(large(40e9), { minDiskFreeGib: 37 });
    }),
  );
  it.effect(
    "holds min_disk_free_percent alone when min_disk_free_gib is 0",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          sessionOn(large(40e9), { minDiskFreeGib: 0 }),
        );
        expect(failure.limit?.required).toBe(10);
        expect(failure.message).toContain("(node.min_disk_free_percent).");
        yield* sessionOn(large(40e9), {
          minDiskFreeGib: 0,
          minDiskFreePercent: 8,
        });
      }),
  );
});

const calm: HostCapacityFacts = {
  diskFreePercent: 50,
  loadPerCpu: 0.1,
  memoryAvailablePercent: 50,
};

/** A host whose memory reading the test sets, and the crossings the guard recorded. */
const fixtureWith = (config: HeadroomConfig) =>
  Effect.gen(function* () {
    const facts = yield* Ref.make(calm);
    const crossings = yield* Ref.make<readonly MemoryCrossing[]>([]);
    const checks = yield* makeHeadroom(
      config,
      Layer.succeed(HostCapacity, { read: Ref.get(facts) }),
      (crossing) => Ref.update(crossings, (all) => [...all, crossing]),
    );
    return {
      checks,
      crossings: Ref.get(crossings),
      setLoad: (loadPerCpu: number) =>
        Ref.update(facts, (current) => ({ ...current, loadPerCpu })),
      setMemory: (memoryAvailablePercent: number) =>
        Ref.update(facts, (current) => ({
          ...current,
          memoryAvailablePercent,
        })),
    };
  });
const fixture = fixtureWith(defaultHeadroomConfig);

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
              "required >= 10 % available (node.min_memory_available_percent)",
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
  it.effect(
    "refuses and reports level changes at the thresholds of [node], not the defaults",
    () =>
      Effect.gen(function* () {
        const config = yield* readHeadroomConfig.pipe(
          Effect.provide(
            Layer.succeed(CurrentNodeSettings, {
              ...defaultNodeSettings,
              minMemoryAvailablePercent: 15,
              warnMemoryAvailablePercent: 30,
            }),
          ),
        );
        const host = yield* fixtureWith(config);
        const { memory, session } = host.checks;

        // Healthy under the defaults (20), already a warning under 30.
        yield* host.setMemory(29);
        yield* Effect.all([session, memory]);
        // A warning under the defaults (10), a refusal under 15.
        yield* host.setMemory(12);
        yield* Effect.forEach([session, memory], (check) =>
          Effect.gen(function* () {
            expect((yield* Effect.flip(check)).message).toContain(
              "measured 12 % available; required >= 15 % available (node.min_memory_available_percent)",
            );
          }),
        );
        // On the refuse threshold counts as the healthier level: admitted, still warning.
        yield* host.setMemory(15);
        yield* Effect.all([session, memory]);
        // On the warn threshold: healthy.
        yield* host.setMemory(30);
        yield* Effect.all([session, memory]);

        expect(yield* host.crossings).toEqual([
          {
            availablePercent: 29,
            level: "warn",
            previousLevel: "ok",
            thresholdPercent: 30,
          },
          {
            availablePercent: 12,
            level: "refuse",
            previousLevel: "warn",
            thresholdPercent: 15,
          },
          {
            availablePercent: 15,
            level: "warn",
            previousLevel: "refuse",
            thresholdPercent: 15,
          },
          {
            availablePercent: 30,
            level: "ok",
            previousLevel: "warn",
            thresholdPercent: 30,
          },
        ]);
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
        "node.max_load_per_cpu",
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
  it.effect(
    "a placement peek answers what a Session check refuses and records no crossing",
    () =>
      Effect.gen(function* () {
        const host = yield* fixture;
        yield* host.setMemory(5);
        const refused = yield* Effect.flip(host.checks.session);
        expect(yield* host.checks.peek).toMatchObject({
          refusal: refused,
        });
        expect(yield* host.crossings).toHaveLength(1);
        yield* host.setMemory(60);
        expect(yield* host.checks.peek).toEqual({
          facts: { ...calm, memoryAvailablePercent: 60 },
        });
        expect(yield* host.crossings).toHaveLength(1);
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
