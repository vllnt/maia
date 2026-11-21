import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database.js";

import {
  executePairingRequest,
  type PairingRequestServices,
} from "./application.js";
import { makePairingDatabaseOperations } from "./database-operations.js";

const ATTACHMENT = new Uint8Array([1]);
const SHOW = { method: "node.pairing.show", parameters: {} } as const;
const PREVIEW = {
  method: "node.pairing.preview",
  parameters: {
    change: { kind: "create", role: "reader" },
    commandId: "command_pair_1",
  },
} as const;
const REDEEM = {
  method: "node.pairing.redeem",
  parameters: { clientId: "laptop", commandId: "command_use_1" },
} as const;

const withServices = <TValue, TError>(
  use: (services: PairingRequestServices) => Effect.Effect<TValue, TError>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const services = {
        database: makePairingDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        ),
        profile: "test",
      };
      return yield* use(services).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            database.close();
          }),
        ),
      );
    }),
  );

describe("pairing requests", () => {
  it("serves the operator a preview, the confirmation that mints a code, and a show", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        expect(yield* executePairingRequest(services, SHOW)).toEqual({
          method: "node.pairing.show",
          pairings: [],
        });
        const preview = yield* executePairingRequest(services, PREVIEW);
        if (preview.method !== "node.pairing.preview")
          return yield* Effect.die(new Error("A preview was expected."));
        const { method: _method, ...parameters } = preview;
        const confirmed = yield* executePairingRequest(services, {
          method: "node.pairing.confirm",
          parameters,
        });
        if (confirmed.method !== "node.pairing.confirm")
          return yield* Effect.die(new Error("A confirmation was expected."));
        const code = confirmed.code ?? "";
        expect(code).toHaveLength(43);
        expect(confirmed).toMatchObject({
          method: "node.pairing.confirm",
          replayed: false,
          revision: "1",
          role: "reader",
          state: "pending",
        });
        const shown = yield* executePairingRequest(services, SHOW);
        expect(shown).toMatchObject({
          pairings: [{ role: "reader", state: "pending" }],
        });
        expect(JSON.stringify(shown)).not.toContain(code);
      }),
    );
  });

  it("refuses a request that carries an Invocation attachment and changes nothing", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const refusals = yield* Effect.forEach(
          [SHOW, PREVIEW] as const,
          (request) =>
            executePairingRequest(services, request, ATTACHMENT).pipe(
              Effect.flip,
            ),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "authentication_failed",
          "authentication_failed",
        ]);
        expect(yield* executePairingRequest(services, SHOW)).toMatchObject({
          pairings: [],
        });
      }),
    );
  });

  it("refuses a redemption from the operator, which the client's code alone authenticates", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const error = yield* executePairingRequest(services, REDEEM).pipe(
          Effect.flip,
        );
        expect(error.code).toBe("authentication_failed");
        expect(error.message).toContain("Maia-Pairing");
        expect(yield* executePairingRequest(services, SHOW)).toMatchObject({
          pairings: [],
        });
      }),
    );
  });
});
