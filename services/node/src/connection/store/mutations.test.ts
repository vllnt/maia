import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { ConnectionRequest } from "../records/index.js";

import {
  accountsDirectory,
  connectionFixture,
  create,
} from "./testing/store-fixture.js";

const GATEWAY_KEY = "gw_store_key_0123456789";
const createGateway = (
  commandId: string,
  name = "vercel",
): ConnectionRequest => ({
  method: "connection.gateway.create",
  parameters: {
    apiKey: GATEWAY_KEY,
    baseUrl: "https://ai-gateway.vercel.sh",
    commandId,
    name,
  },
});
const everyText = (database: DatabaseSync) =>
  Effect.sync(() =>
    [
      "SELECT * FROM command_receipts",
      "SELECT * FROM domain_events",
      "SELECT * FROM connections",
      "SELECT * FROM connection_gateways",
    ]
      .flatMap((sql) => database.prepare(sql).all())
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );

it.effect("journals a gateway with its base URL and no trace of its key", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    const created = yield* fixture.run(createGateway("command_gateway"));
    expect(created).toMatchObject({
      connection: {
        configRoot: {
          kind: "maia-managed",
          path: `${accountsDirectory}/connection_1`,
        },
        executor: "gateway",
        gateway: { baseUrl: "https://ai-gateway.vercel.sh" },
        limitedUntil: JSON.parse("null"),
        revision: "1",
      },
      delivery: "new",
      method: "connection.gateway.create",
    });
    expect(JSON.stringify(created)).not.toContain(GATEWAY_KEY);
    expect(yield* everyText(fixture.database)).not.toContain(GATEWAY_KEY);
    const replay = yield* fixture.run(createGateway("command_gateway"));
    expect(replay).toMatchObject({ delivery: "duplicate" });
    const listed = yield* fixture.run({
      method: "connection.list",
      parameters: { limit: 10 },
    });
    expect(listed).toMatchObject({
      items: [{ executor: "gateway", name: "vercel" }],
    });
    expect(
      yield* Effect.flip(fixture.run(createGateway("command_again"))),
    ).toMatchObject({ code: "storage_conflict" });
    expect(
      yield* Effect.flip(
        fixture.run(create("command_vendor", { name: "vercel" })),
      ),
    ).toMatchObject({ code: "storage_conflict" });
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses vendor usage and limit windows on a gateway and keeps it readable",
  () =>
    Effect.gen(function* () {
      const fixture = yield* connectionFixture;
      yield* fixture.run(createGateway("command_gateway"));
      const at = "2026-10-02T10:00:00.000Z";
      expect(
        yield* Effect.flip(
          fixture.operations.recordConnectionUsage("connection_1", {
            checkedAt: at,
            windows: [],
          }),
        ),
      ).toMatchObject({ code: "configuration_invalid" });
      yield* Effect.exit(
        fixture.operations.recordConnectionLimit({
          connectionId: "connection_1",
          limitedUntil: "2099-01-01T00:00:00.000Z",
        }),
      );
      expect(
        yield* fixture.operations.readConnection("connection_1"),
      ).toMatchObject({
        executor: "gateway",
        limitedUntil: JSON.parse("null"),
      });
      expect(() => {
        fixture.database.exec(
          "UPDATE connection_gateways SET base_url = 'https://elsewhere.example.com'",
        );
      }).toThrow();
      expect(() => {
        fixture.database.exec("DELETE FROM connection_gateways");
      }).toThrow();
    }).pipe(Effect.scoped),
);
