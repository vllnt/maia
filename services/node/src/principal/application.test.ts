import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  executePrincipalRequest,
  type PrincipalRequestServices,
} from "./application.js";
import { makePrincipalDatabaseOperations } from "./database-operations.js";

const ATTACHMENT = new Uint8Array([1]);
const SHOW = { method: "node.principal.show", parameters: {} } as const;
const PREVIEW = {
  method: "node.principal.preview",
  parameters: {
    change: { kind: "create", name: "front-desk", role: "reader" },
    commandId: "command_bot_1",
  },
} as const;

const withServices = <TValue, TError>(
  use: (services: PrincipalRequestServices) => Effect.Effect<TValue, TError>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const services = {
        database: makePrincipalDatabaseOperations(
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

describe("principal requests", () => {
  it("serves the operator a preview, the confirmation that mints a token, and a show", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        expect(yield* executePrincipalRequest(services, SHOW)).toEqual({
          method: "node.principal.show",
          principals: [],
        });
        const preview = yield* executePrincipalRequest(services, PREVIEW);
        if (preview.method !== "node.principal.preview")
          return yield* Effect.die(new Error("A preview was expected."));
        const { method: _method, ...parameters } = preview;
        const confirmed = yield* executePrincipalRequest(services, {
          method: "node.principal.confirm",
          parameters,
        });
        if (confirmed.method !== "node.principal.confirm")
          return yield* Effect.die(new Error("A confirmation was expected."));
        const token = confirmed.token ?? "";
        expect(token).toHaveLength(43);
        expect(confirmed).toMatchObject({
          method: "node.principal.confirm",
          name: "front-desk",
          replayed: false,
          revision: "1",
          role: "reader",
          state: "active",
        });
        const shown = yield* executePrincipalRequest(services, SHOW);
        expect(shown).toMatchObject({
          principals: [{ kind: "bot", name: "front-desk", state: "active" }],
        });
        expect(JSON.stringify(shown)).not.toContain(token);
        const resolved = yield* services.database.resolveBotToken(token);
        expect(resolved).toMatchObject({
          name: "front-desk",
          principalId: confirmed.principalId,
          role: "reader",
        });
      }),
    );
  });

  it("refuses a request that carries an Invocation attachment and changes nothing", async () => {
    await withServices((services) =>
      Effect.gen(function* () {
        const refusals = yield* Effect.forEach(
          [SHOW, PREVIEW] as const,
          (request) =>
            executePrincipalRequest(services, request, ATTACHMENT).pipe(
              Effect.flip,
            ),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "authentication_failed",
          "authentication_failed",
        ]);
        expect(yield* executePrincipalRequest(services, SHOW)).toMatchObject({
          principals: [],
        });
      }),
    );
  });
});
