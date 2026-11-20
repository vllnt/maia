import { it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import { describe, expect } from "vitest";

import { defaultHeadroomConfig, readHeadroomConfig } from "./headroom.js";

const load = (values: Record<string, unknown>) =>
  readHeadroomConfig.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(values))),
  );

describe("host headroom configuration", () => {
  it.effect("enables the default thresholds", () =>
    Effect.gen(function* () {
      expect(yield* load({})).toEqual(defaultHeadroomConfig);
    }),
  );
  it.effect("loads custom thresholds and the disable switch", () =>
    Effect.gen(function* () {
      expect(
        yield* load({
          ["MAIA_NODE_HEADROOM_ENABLED"]: "false",
          ["MAIA_NODE_MAX_LOAD_PER_CPU"]: "0.75",
          ["MAIA_NODE_MIN_DISK_FREE_PERCENT"]: "15",
          ["MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT"]: "20",
          ["MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT"]: "35",
        }),
      ).toEqual({
        enabled: false,
        maximumLoadPerCpu: 0.75,
        minimumDiskFreePercent: 15,
        minimumMemoryAvailablePercent: 20,
        warnMemoryAvailablePercent: 35,
      });
    }),
  );
  [
    "MAIA_NODE_MAX_LOAD_PER_CPU",
    "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
    "MAIA_NODE_MIN_DISK_FREE_PERCENT",
    "MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT",
  ].forEach((name) => {
    ["-1", "NaN", "Infinity", "bad"].forEach((value) => {
      it.effect(`rejects invalid ${name}=${value}`, () =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(load({ [name]: value }))).toMatchObject({
            code: "configuration_invalid",
            message: expect.stringContaining(name),
          });
        }),
      );
    });
  });
  [
    "MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT",
    "MAIA_NODE_MIN_DISK_FREE_PERCENT",
    "MAIA_NODE_WARN_MEMORY_AVAILABLE_PERCENT",
  ].forEach((name) => {
    it.effect(`rejects ${name} above 100`, () =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(load({ [name]: "101" }))).toMatchObject({
          code: "configuration_invalid",
        });
      }),
    );
  });
  it.effect("rejects a malformed enable switch", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.flip(load({ ["MAIA_NODE_HEADROOM_ENABLED"]: "bad" })),
      ).toMatchObject({ code: "configuration_invalid" });
    }),
  );
});
