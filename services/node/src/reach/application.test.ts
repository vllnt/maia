import { Effect, type Scope, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  executeReachRequest,
  makeReach,
  type ReachRequestServices,
} from "./application.js";
import { makeReachDatabaseOperations } from "./database-operations.js";

const PROFILE = "test";
const ATTACHMENT = new Uint8Array([1]);
const SHOW = { method: "node.reach.show", parameters: {} } as const;
const PREVIEW = {
  method: "node.reach.preview",
  parameters: { change: {}, commandId: "command_off" },
} as const;

const withServices = (
  use: (
    services: Required<ReachRequestServices>,
  ) => Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            database.close();
          }),
        );
        const stored = makeReachDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        yield* use({ profile: PROFILE, reach: yield* makeReach(stored) });
      }),
    ),
  );

const confirmationOf = (services: Required<ReachRequestServices>) =>
  Effect.gen(function* () {
    const preview = yield* executeReachRequest(services, PREVIEW);
    if (preview.method !== "node.reach.preview")
      return yield* Effect.die(new Error("A preview was expected."));
    const { method: _method, ...parameters } = preview;
    return { method: "node.reach.confirm", parameters } as const;
  });

describe("reach requests", () => {
  it("serves the operator a show, a preview and the confirmation of a change that opens nothing", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        expect(yield* executeReachRequest(services, SHOW)).toEqual({
          method: "node.reach.show",
          revision: "0",
          state: "off",
        });
        const confirmation = yield* confirmationOf(services);
        expect(confirmation.parameters).toMatchObject({
          change: {},
          commandId: "command_off",
          revision: "0",
        });
        const confirmed = yield* executeReachRequest(services, confirmation);
        expect(confirmed).toMatchObject({
          applied: { state: "off" },
          method: "node.reach.confirm",
          replayed: false,
          revision: "1",
        });
      }),
    );
  });

  it("says in data that a bind is served as cleartext HTTP and says nothing for a disable", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const bind = { address: "100.64.0.7", port: 7788 };
        const [enable, disable] = yield* Effect.forEach(
          [{ bind }, {}],
          (change) =>
            executeReachRequest(services, {
              method: "node.reach.preview",
              parameters: { change, commandId: "command_transport" },
            }),
        );
        expect(enable).toMatchObject({
          change: { bind },
          transport: "cleartext-http",
        });
        expect(disable).not.toHaveProperty("transport");
      }),
    );
  });

  it("refuses a request that carries an Invocation attachment and changes nothing", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const refusals = yield* Effect.forEach(
          [SHOW, PREVIEW, yield* confirmationOf(services)] as const,
          (request) =>
            executeReachRequest(services, request, ATTACHMENT).pipe(
              Effect.flip,
            ),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "authentication_failed",
          "authentication_failed",
          "authentication_failed",
        ]);
        expect(yield* executeReachRequest(services, SHOW)).toMatchObject({
          revision: "0",
        });
      }),
    );
  });

  it("answers command_not_implemented where the Node composes no reach", async () => {
    await Effect.runPromise(
      executeReachRequest({ profile: PROFILE }, SHOW).pipe(
        Effect.flip,
        Effect.tap((error) => {
          expect(error).toMatchObject({ code: "command_not_implemented" });
          return Effect.void;
        }),
      ),
    );
  });
});
