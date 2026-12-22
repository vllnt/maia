import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";

import { defaultAdmissionCaps, readAdmissionCaps } from "./admission.js";

describe("Node admission configuration", () => {
  it.effect("keeps today's defaults", () =>
    Effect.gen(function* () {
      expect(yield* readAdmissionCaps).toEqual({
        defaultAccountSessions: 2,
        maximumActiveSessions: 8,
      });
      expect(defaultAdmissionCaps).toEqual(yield* readAdmissionCaps);
    }),
  );
  it.effect("reads the two caps from the node settings", () =>
    Effect.gen(function* () {
      expect(
        yield* readAdmissionCaps.pipe(
          Effect.provideService(CurrentNodeSettings, {
            ...defaultNodeSettings,
            defaultAccountSessions: 64,
            maxActiveSessions: 12,
          }),
        ),
      ).toEqual({ defaultAccountSessions: 64, maximumActiveSessions: 12 });
    }),
  );
});
