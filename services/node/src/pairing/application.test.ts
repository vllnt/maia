import { Cause, Effect, Exit, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  executePairingRequest,
  pairedClientServices,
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

/** What `pairedClientServices` does for each `node.panel_origin` value, on one database. */
const startedWith = (values: readonly (string | undefined)[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const operations = makePairingDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      return yield* Effect.forEach(values, (panelOrigin) =>
        pairedClientServices(operations, () =>
          Effect.die(new Error("No operation runs in this test.")),
        ).pipe(
          Effect.provideService(CurrentNodeSettings, {
            ...defaultNodeSettings,
            ...(panelOrigin === undefined ? {} : { panelOrigin }),
          }),
          Effect.exit,
        ),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            database.close();
          }),
        ),
      );
    }),
  );

const failureOf = (exit: Exit.Exit<unknown, NodeRuntimeError>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

describe("the panel's one extra origin", () => {
  it("gives the panel no origin while node.panel_origin is unset, and the origin a browser sends once it is set", async () => {
    const exits = await startedWith([
      undefined,
      "https://panel.example.internal",
      "https://Panel.Example.Internal/",
      "https://panel.example.internal:443",
      "https://panel.example.internal:8443",
    ]);
    const origins = exits.map((exit) =>
      Exit.isSuccess(exit) ? exit.value.panel : undefined,
    );
    expect(origins[0]).not.toHaveProperty("origin");
    expect(origins.slice(1).map((panel) => panel?.origin)).toEqual([
      "https://panel.example.internal",
      "https://panel.example.internal",
      "https://panel.example.internal",
      "https://panel.example.internal:8443",
    ]);
  });

  it("fails the start, naming the key and never the value, when the setting is not one https origin", async () => {
    const exits = await startedWith([
      "http://panel.example.internal",
      "https://panel.example.internal/panel/",
      "https://owner:secret@panel.example.internal",
      "https://panel.example.internal?next=1",
      "panel.example.internal",
    ]);
    const failures = exits.map((exit) => failureOf(exit));
    expect(
      failures.map((failure) => (failure as NodeRuntimeError).code),
    ).toEqual(failures.map(() => "configuration_invalid"));
    failures.forEach((failure) => {
      const { message } = failure as NodeRuntimeError;
      expect(message).toContain("node.panel_origin");
      expect(message).not.toMatch(/secret|owner|panel\.example\.internal/u);
    });
  });
});
