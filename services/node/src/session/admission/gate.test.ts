import { it } from "@effect/vitest";
import { Effect, Layer, Logger, Ref } from "effect";
import { describe, expect } from "vitest";

import {
  defaultHeadroomConfig,
  type HeadroomConfig,
} from "../../configuration/index.js";

import { peekHostHeadroom, requireHostHeadroom } from "./gate.js";
import {
  HostCapacity,
  type HostCapacityFacts,
  type HostCapacityReading,
  HostCapacityUnavailable,
  type HostResource,
} from "./host.js";

const threshold: HostCapacityFacts = {
  diskFreePercent: 10,
  loadPerCpu: 1,
  memoryAvailablePercent: 10,
};
/** The reading each limit applies to; `threshold` holds the default limits. */
const readingOf = {
  cpu: "loadPerCpu",
  disk: "diskFreePercent",
  memory: "memoryAvailablePercent",
} as const;
const check = (facts: HostCapacityReading) =>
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
  [
    "memory",
    { ...threshold, memoryAvailablePercent: 9.8765 },
    "9.88 %",
    ">= 10 % available",
  ],
] as const;

describe("host headroom admission", () => {
  lowHeadroom.forEach(([resource, facts, measured, required]) => {
    it.effect(`refuses low ${resource} with measured and required values`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(check(facts));
        expect(error).toMatchObject({
          code: "saturated",
          limit: {
            measured: facts[readingOf[resource]],
            required: threshold[readingOf[resource]],
          },
          resource,
          retryable: true,
          saturation: "host",
        });
        expect(error.message).toContain(
          `Host ${resource} headroom refused: measured ${measured}`,
        );
        expect(error.message).toContain(`required ${required}`);
      }),
    );
  });
  (
    [
      ["cpu", { ...threshold, loadPerCpu: 2 }, "node.max_load_per_cpu"],
      [
        "memory",
        { ...threshold, memoryAvailablePercent: 1 },
        "node.min_memory_available_percent",
      ],
      [
        "disk",
        { ...threshold, diskFreePercent: 1 },
        "node.min_disk_free_percent",
      ],
    ] as const
  ).forEach(([resource, facts, setting]) => {
    it.effect(`names the setting that holds the ${resource} threshold`, () =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(check(facts))).message).toContain(
          `(${setting}).`,
        );
      }),
    );
  });
  it.effect("passes at every exact threshold", () => check(threshold));
  it.effect("checks only the listed resources", () =>
    Effect.gen(function* () {
      const memoryOnly = (facts: HostCapacityFacts) =>
        requireHostHeadroom(defaultHeadroomConfig, {
          resources: ["memory"],
        }).pipe(
          Effect.provide(
            Layer.succeed(HostCapacity, { read: Effect.succeed(facts) }),
          ),
        );
      yield* memoryOnly({ ...threshold, diskFreePercent: 0, loadPerCpu: 9 });
      expect(
        (yield* Effect.flip(
          memoryOnly({ ...threshold, memoryAvailablePercent: 9 }),
        )).message,
      ).toContain("Host memory headroom refused");
    }),
  );
  it.effect("reports the memory reading before any threshold refuses", () =>
    Effect.gen(function* () {
      const seen: number[] = [];
      const error = yield* requireHostHeadroom(defaultHeadroomConfig, {
        onMemory: (percent) =>
          Effect.sync(() => {
            seen.push(percent);
          }),
      }).pipe(
        Effect.provide(
          Layer.succeed(HostCapacity, {
            read: Effect.succeed({
              ...threshold,
              loadPerCpu: 5,
              memoryAvailablePercent: 7,
            }),
          }),
        ),
        Effect.flip,
      );
      expect(error.message).toContain("Host cpu headroom refused");
      expect(seen).toEqual([7]);
    }),
  );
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
        expect(error).toMatchObject({
          code: "saturated",
          resource,
          retryable: true,
          saturation: "host",
        });
        expect(error.message).toContain(
          `Host ${resource} headroom refused: measured unavailable`,
        );
        expect(error.message).toContain("required");
        expect(error.limit).toBeUndefined();
      }),
    );
  });
  (
    [
      ["cpu", { ...threshold, loadPerCpu: Number.NaN }],
      ["cpu", { ...threshold, loadPerCpu: -1 }],
      [
        "memory",
        { ...threshold, memoryAvailablePercent: Number.POSITIVE_INFINITY },
      ],
      ["memory", { ...threshold, memoryAvailablePercent: 101 }],
      ["disk", { ...threshold, diskFreePercent: -1 }],
    ] as const
  ).forEach(([resource, facts]) => {
    it.effect(`refuses invalid facts ${JSON.stringify(facts)}`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(check(facts));
        expect(error).toMatchObject({ resource, saturation: "host" });
        expect(error.message).toContain("measured unavailable");
      }),
    );
  });
});

const GIB = 1024 ** 3;
const GB = 1e9;
/** A host that reads a disk of this size with this much free, and headroom everywhere else. */
const disk = (totalBytes: number, freeBytes: number): HostCapacityReading => ({
  ...threshold,
  diskFreePercent: (freeBytes * 100) / totalBytes,
  diskTotalBytes: totalBytes,
});
const checkWith = (config: HeadroomConfig, facts: HostCapacityReading) =>
  requireHostHeadroom(config).pipe(
    Effect.provide(
      Layer.succeed(HostCapacity, { read: Effect.succeed(facts) }),
    ),
  );

describe("the free-disk floor at admission", () => {
  it.effect("admits a 460 GB disk with 40 GB free under the defaults", () =>
    check(disk(460 * GB, 40 * GB)),
  );
  it.effect(
    "refuses a 460 GB disk with 9 GiB free, naming the size key and the floor it applied",
    () =>
      Effect.gen(function* () {
        const required = (10 * GIB * 100) / (460 * GB);
        const error = yield* Effect.flip(check(disk(460 * GB, 9 * GIB)));
        expect(error).toMatchObject({
          code: "saturated",
          limit: { measured: (9 * GIB * 100) / (460 * GB), required },
          resource: "disk",
          retryable: true,
          saturation: "host",
        });
        expect(required).toBeCloseTo(2.3342, 4);
        expect(error.message).toContain(
          "required >= 2.33 % free (node.min_disk_free_gib).",
        );
        expect(error.message).not.toContain("node.min_disk_free_percent");
      }),
  );
  it.effect(
    "refuses a 40 GB disk with 3 GB free, naming the percentage key",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(check(disk(40 * GB, 3 * GB)));
        expect(error).toMatchObject({
          limit: { measured: 7.5, required: 10 },
          resource: "disk",
          saturation: "host",
        });
        expect(error.message).toContain(
          "required >= 10 % free (node.min_disk_free_percent).",
        );
        expect(error.message).not.toContain("node.min_disk_free_gib");
      }),
  );
  it.effect(
    "admits free space equal to the size floor and refuses one byte less",
    () =>
      Effect.gen(function* () {
        yield* check(disk(400 * GIB, 10 * GIB));
        const error = yield* Effect.flip(check(disk(400 * GIB, 10 * GIB - 1)));
        expect(error.limit?.required).toBe(2.5);
        expect(error.message).toContain("(node.min_disk_free_gib).");
      }),
  );
  it.effect("holds the percentage alone when the size floor is 0", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        checkWith(
          { ...defaultHeadroomConfig, minimumDiskFreeGib: 0 },
          disk(460 * GB, 40 * GB),
        ),
      );
      expect(error.limit).toEqual({
        measured: (40 * GB * 100) / (460 * GB),
        required: 10,
      });
      expect(error.message).toContain("(node.min_disk_free_percent).");
    }),
  );
  it.effect("holds no floor when the percentage is 0, whatever the size", () =>
    checkWith(
      { ...defaultHeadroomConfig, minimumDiskFreePercent: 0 },
      disk(460 * GB, 0),
    ),
  );
  it.effect("applies a configured size", () =>
    Effect.gen(function* () {
      const config = { ...defaultHeadroomConfig, minimumDiskFreeGib: 20 };
      yield* checkWith(config, disk(400 * GIB, 20 * GIB));
      const error = yield* Effect.flip(
        checkWith(config, disk(400 * GIB, 19 * GIB)),
      );
      expect(error.limit).toEqual({ measured: 4.75, required: 5 });
    }),
  );
  it.effect(
    "holds the percentage when the host gives no usable disk size",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          check({ ...disk(460 * GB, 40 * GB), diskTotalBytes: Number.NaN }),
        );
        expect(error.limit?.required).toBe(10);
        expect(error.message).toContain("(node.min_disk_free_percent).");
      }),
  );
  it.effect("logs the key that decided and the floor it applied", () =>
    Effect.gen(function* () {
      const logged: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        logged.push(message);
      });
      yield* Effect.flip(check(disk(400 * GIB, 9 * GIB))).pipe(
        Effect.provide(Logger.layer([logger])),
      );
      expect(logged.flat().find((part) => part instanceof Map)).toEqual(
        new Map<string, unknown>([
          ["measured", 2.25],
          ["required", 2.5],
          ["resource", "disk"],
          ["setting", "node.min_disk_free_gib"],
        ]),
      );
    }),
  );
});

const peek = (
  read: Effect.Effect<HostCapacityReading, HostCapacityUnavailable>,
  config: HeadroomConfig = defaultHeadroomConfig,
) =>
  peekHostHeadroom(config).pipe(
    Effect.provide(Layer.succeed(HostCapacity, { read })),
  );

describe("host headroom peek", () => {
  lowHeadroom.forEach(([resource, facts]) => {
    it.effect(
      `answers low ${resource} in the words the gate refuses with`,
      () =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(check(facts));
          expect(yield* peek(Effect.succeed(facts))).toEqual({
            facts,
            refusal: refused,
          });
        }),
    );
  });
  it.effect(
    "answers the size floor as the gate refuses it, and never the disk's size",
    () =>
      Effect.gen(function* () {
        const short = disk(460 * GB, 9 * GIB);
        const roomy = disk(460 * GB, 40 * GB);
        const refused = yield* Effect.flip(check(short));
        expect(refused.message).toContain("(node.min_disk_free_gib).");
        expect(yield* peek(Effect.succeed(short))).toStrictEqual({
          facts: { ...threshold, diskFreePercent: short.diskFreePercent },
          refusal: refused,
        });
        expect(yield* peek(Effect.succeed(roomy))).toStrictEqual({
          facts: { ...threshold, diskFreePercent: roomy.diskFreePercent },
        });
      }),
  );
  it.effect(
    "answers the readings, and no refusal, when the host has room",
    () =>
      Effect.gen(function* () {
        expect(yield* peek(Effect.succeed(threshold))).toEqual({
          facts: threshold,
        });
      }),
  );
  (
    ["cpu", "memory", "disk"] as const satisfies readonly HostResource[]
  ).forEach((resource) => {
    it.effect(`answers an unreadable ${resource} as the gate refuses it`, () =>
      Effect.gen(function* () {
        const read = Effect.fail(new HostCapacityUnavailable({ resource }));
        const refused = yield* Effect.flip(
          requireHostHeadroom(defaultHeadroomConfig).pipe(
            Effect.provide(Layer.succeed(HostCapacity, { read })),
          ),
        );
        expect(yield* peek(read)).toEqual({ refusal: refused });
      }),
    );
  });
  it.effect(
    "withholds readings that are not numbers in range, and refuses on them",
    () =>
      Effect.gen(function* () {
        const facts = { ...threshold, loadPerCpu: Number.NaN };
        const refused = yield* Effect.flip(check(facts));
        expect(yield* peek(Effect.succeed(facts))).toEqual({
          refusal: refused,
        });
      }),
  );
  it.effect(
    "shows the readings but never refuses when admission is disabled",
    () =>
      Effect.gen(function* () {
        const disabled = { ...defaultHeadroomConfig, enabled: false };
        const busy = { ...threshold, loadPerCpu: 9 };
        expect(yield* peek(Effect.succeed(busy), disabled)).toEqual({
          facts: busy,
        });
        expect(
          yield* peek(
            Effect.fail(new HostCapacityUnavailable({ resource: "disk" })),
            disabled,
          ),
        ).toEqual({});
      }),
  );
  it.effect("logs nothing when it finds a refusal", () =>
    Effect.gen(function* () {
      const logged: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        logged.push(message);
      });
      yield* peek(Effect.succeed({ ...threshold, loadPerCpu: 2 })).pipe(
        Effect.provide(Logger.layer([logger])),
      );
      expect(logged).toEqual([]);
      yield* Effect.flip(check({ ...threshold, loadPerCpu: 2 })).pipe(
        Effect.provide(Logger.layer([logger])),
      );
      expect(logged).not.toEqual([]);
    }),
  );
});
