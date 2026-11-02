import { it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import { describe, expect } from "vitest";

import { makeSessionHeadroom } from "./headroom.js";

const strictest = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    ["MAIA_NODE_MAX_LOAD_PER_CPU"]: "0",
    ["MAIA_NODE_MIN_DISK_FREE_PERCENT"]: "100",
    ["MAIA_NODE_MIN_MEMORY_AVAILABLE_PERCENT"]: "100",
  }),
);

describe("session headroom check", () => {
  it.effect("admits on an idle host even at the strictest thresholds", () =>
    Effect.gen(function* () {
      const check = yield* makeSessionHeadroom("/", "idle");
      yield* check;
    }).pipe(Effect.provide(strictest)),
  );
  it.effect("refuses as saturated when live facts miss the thresholds", () =>
    Effect.gen(function* () {
      const check = yield* makeSessionHeadroom("/", "live");
      const failure = yield* Effect.flip(check);
      expect(failure.code).toBe("saturated");
    }).pipe(Effect.provide(strictest)),
  );
  it.effect("rejects invalid settings before building the check", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(makeSessionHeadroom("/", "live"));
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
