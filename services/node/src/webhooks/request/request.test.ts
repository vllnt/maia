import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";
import { makeWebhooksDatabaseOperations } from "../index.js";
import { count, spec } from "../testing/store.js";

import { executeWebhooksRequest } from "./application.js";
import {
  isWebhooksRequest,
  parseWebhooksRequest,
  type WebhooksRequest,
} from "./contract.js";

/** The Node's webhooks services over a fresh migrated database, with the profile's operator authenticated. */
const setup = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  const services = {
    database: makeWebhooksDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    ),
    profile: "fixture",
  };
  return { database, services };
});

const addPreview: WebhooksRequest = {
  method: "webhooks.change.preview",
  parameters: { change: { kind: "add", spec }, commandId: "command_hook_add" },
};
const list: WebhooksRequest = {
  method: "webhooks.list",
  parameters: { limit: 10 },
};

describe("who may use webhooks", () => {
  it.effect("lets the operator preview, confirm and list a webhook", () =>
    Effect.gen(function* () {
      const { database, services } = yield* setup;
      const shown = yield* executeWebhooksRequest(services, addPreview);
      if (shown.method !== "webhooks.change.preview")
        throw new Error("preview");
      expect(count(database, "webhook_previews")).toBe(1);
      const added = yield* executeWebhooksRequest(services, {
        method: "webhooks.change.confirm",
        parameters: {
          change: shown.change,
          commandId: shown.commandId,
          inputDigest: shown.inputDigest,
          proof: shown.proof,
        },
      });
      expect(added.method).toBe("webhooks.change.confirm");
      const listed = yield* executeWebhooksRequest(services, list);
      if (listed.method !== "webhooks.list") throw new Error("list");
      expect(listed.items).toHaveLength(1);
      expect(count(database, "webhooks")).toBe(1);
    }),
  );

  it.effect(
    "refuses a caller that carries an Invocation credential before the store runs",
    () =>
      Effect.gen(function* () {
        const { database, services } = yield* setup;
        const credential = new Uint8Array(32).fill(7);
        const errors = yield* Effect.forEach([addPreview, list], (request) =>
          Effect.flip(executeWebhooksRequest(services, request, credential)),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
          expect(error.message).toContain("authenticated operator");
        });
        expect(count(database, "webhook_previews")).toBe(0);
        expect(count(database, "webhooks")).toBe(0);
      }),
  );
});

describe("the webhooks request contract", () => {
  it("reads a webhooks payload and refuses any other method", () => {
    const status = { method: "node.status", parameters: {} } as const;
    expect(isWebhooksRequest(addPreview)).toBe(true);
    expect(isWebhooksRequest(status)).toBe(false);
    expect(parseWebhooksRequest(addPreview)).toEqual(addPreview);
    expect(() => parseWebhooksRequest(status)).toThrow(
      "Expected a webhooks request.",
    );
  });
});
