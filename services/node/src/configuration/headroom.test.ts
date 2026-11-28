import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";

import { defaultHeadroomConfig, readHeadroomConfig } from "./headroom.js";

describe("host headroom configuration", () => {
  it.effect("enables the default thresholds", () =>
    Effect.gen(function* () {
      expect(yield* readHeadroomConfig).toEqual(defaultHeadroomConfig);
      expect(defaultHeadroomConfig).toEqual({
        enabled: true,
        maximumLoadPerCpu: 1,
        minimumDiskFreeGib: 10,
        minimumDiskFreePercent: 10,
        minimumMemoryAvailablePercent: 10,
        warnMemoryAvailablePercent: 20,
      });
    }),
  );
  it.effect(
    "reads the five thresholds and the switch from the node settings",
    () =>
      Effect.gen(function* () {
        expect(
          yield* readHeadroomConfig.pipe(
            Effect.provideService(CurrentNodeSettings, {
              ...defaultNodeSettings,
              headroomEnabled: false,
              maxLoadPerCpu: 0.75,
              minDiskFreeGib: 25,
              minDiskFreePercent: 15,
              minMemoryAvailablePercent: 20,
              warnMemoryAvailablePercent: 35,
            }),
          ),
        ).toEqual({
          enabled: false,
          maximumLoadPerCpu: 0.75,
          minimumDiskFreeGib: 25,
          minimumDiskFreePercent: 15,
          minimumMemoryAvailablePercent: 20,
          warnMemoryAvailablePercent: 35,
        });
      }),
  );
});
