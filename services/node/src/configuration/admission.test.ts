import { it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import { describe, expect } from "vitest";

import { readAdmissionCaps } from "./admission.js";

const load = (values: Record<string, unknown>) =>
  readAdmissionCaps.pipe(
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(values))),
  );

describe("Node admission configuration", () => {
  it.effect("keeps today's defaults", () =>
    Effect.gen(function* () {
      expect(yield* load({})).toEqual({
        defaultAccountSessions: 2,
        maximumActiveSessions: 8,
      });
    }),
  );
  it.effect("accepts configured values through the hard upper bound", () =>
    Effect.gen(function* () {
      expect(
        yield* load({
          ["MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS"]: "64",
          ["MAIA_NODE_MAX_ACTIVE_SESSIONS"]: "64",
        }),
      ).toEqual({ defaultAccountSessions: 64, maximumActiveSessions: 64 });
    }),
  );
  [
    "MAIA_NODE_MAX_ACTIVE_SESSIONS",
    "MAIA_NODE_DEFAULT_ACCOUNT_SESSIONS",
  ].forEach((name) => {
    ["0", "-1", "65", "2.5", "bad"].forEach((value) => {
      it.effect(`refuses ${name}=${value} at config load`, () =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(load({ [name]: value }))).toMatchObject({
            code: "configuration_invalid",
            message: `${name} must be an integer between 1 and 64.`,
          });
        }),
      );
    });
  });
});
