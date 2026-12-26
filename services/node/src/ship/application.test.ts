import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeShipFixture, SESSION_ID } from "../testing/seeds/index.js";

import { executeShipRequest } from "./application.js";
import type { ShipRequest } from "./contract.js";

const SHIP_PREVIEW: ShipRequest = {
  method: "session.git.ship.preview",
  parameters: { commandId: "command_ship", sessionId: SESSION_ID },
};

const requests: readonly ShipRequest[] = [
  SHIP_PREVIEW,
  {
    method: "pr.merge.preview",
    parameters: {
      commandId: "command_merge",
      number: 7,
      repository: "acme/app",
    },
  },
];

describe("who ships and merges", () => {
  it.effect(
    "refuses a caller that carries an Invocation credential, before reading anything",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeShipFixture();
        const credential = new Uint8Array(32).fill(7);
        const errors = yield* Effect.forEach(requests, (request) =>
          Effect.flip(
            executeShipRequest(
              { profile: "fixture", services: fixture.services },
              request,
              credential,
            ),
          ),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
          expect(error.message).toContain("a person confirms it");
        });
        expect(fixture.codeHost.state.calls).toEqual([]);
      }),
  );

  it.effect("lets the authenticated operator preview a ship", () =>
    Effect.gen(function* () {
      const fixture = yield* makeShipFixture();
      expect(
        yield* executeShipRequest(
          { profile: "fixture", services: fixture.services },
          SHIP_PREVIEW,
        ),
      ).toMatchObject({ method: "session.git.ship.preview" });
    }),
  );
});
