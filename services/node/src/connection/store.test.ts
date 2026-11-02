import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";

import type { ConnectionRequest } from "./contract.js";
import { makeConnectionDatabaseOperations } from "./database-operations.js";

const accountsDirectory = "/private/maia/state/accounts";
const connectionFixtureWith = (defaultAccountSessions?: number) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const value = new DatabaseSync(":memory:");
        configureDatabase(value);
        applyMigrations(
          value,
          LATEST_SCHEMA_VERSION,
          "1970-01-01T00:00:00.000Z",
        );
        return value;
      }),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    let id = 0;
    const operations = makeConnectionDatabaseOperations({
      accountsDirectory,
      ...(defaultAccountSessions === undefined
        ? {}
        : { defaultAccountSessions }),
      database,
      makeId: () => `connection_${String(++id)}`,
      semaphore: yield* Semaphore.make(1),
    });
    const run = (request: ConnectionRequest) =>
      operations.executeConnectionRequest("actor_local_user", request);
    return { database, operations, run };
  });
const connectionFixture = connectionFixtureWith();
const create = (
  commandId: string,
  overrides: Partial<
    Extract<ConnectionRequest, { method: "connection.create" }>["parameters"]
  > = {},
): ConnectionRequest => ({
  method: "connection.create",
  parameters: {
    commandId,
    configRootKind: "maia-managed",
    executor: "codex-cli",
    name: "codex-acme",
    ...overrides,
  },
});
const setState = (
  commandId: string,
  expectedRevision: string,
  state: "disabled" | "enabled",
): ConnectionRequest => ({
  method: "connection.state.set",
  parameters: {
    commandId,
    connectionId: "connection_1",
    expectedRevision,
    state,
  },
});
const setCapacity = (
  commandId: string,
  expectedRevision: string,
  maxConcurrentSessions: number,
): ConnectionRequest => ({
  method: "connection.capacity.set",
  parameters: {
    commandId,
    connectionId: "connection_1",
    expectedRevision,
    maxConcurrentSessions,
  },
});
const count = (database: DatabaseSync, table: string) =>
  Effect.sync(
    () => database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n,
  );

it.effect(
  "creates a managed connection with a Node-derived root and receipt",
  () =>
    Effect.gen(function* () {
      const fixture = yield* connectionFixture;
      const created = yield* fixture.run(create("command_create"));
      expect(created).toMatchObject({
        connection: {
          configRoot: {
            kind: "maia-managed",
            path: `${accountsDirectory}/connection_1`,
          },
          connectionId: "connection_1",
          executor: "codex-cli",
          limitedUntil: JSON.parse("null"),
          maxConcurrentSessions: 2,
          revision: "1",
          state: "enabled",
        },
        delivery: "new",
        method: "connection.create",
        receipt: {
          aggregateRevision: "1",
          target: { id: "connection_1", type: "connection" },
        },
      });
      expect(yield* count(fixture.database, "command_receipts")).toBe(1);
      expect(yield* count(fixture.database, "domain_events")).toBe(1);
    }).pipe(Effect.scoped),
);

it.effect("replays duplicates and rejects a reused command id", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    const first = yield* fixture.run(create("command_create"));
    const replay = yield* fixture.run(create("command_create"));
    expect(replay).toEqual({ ...first, delivery: "duplicate" });
    const reused = yield* Effect.flip(
      fixture.run(create("command_create", { name: "other" })),
    );
    expect(reused.code).toBe("storage_conflict");
    expect(yield* count(fixture.database, "connections")).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "rejects duplicate names and a second system default per executor",
  () =>
    Effect.gen(function* () {
      const fixture = yield* connectionFixture;
      yield* fixture.run(create("command_1"));
      const sameName = yield* Effect.flip(fixture.run(create("command_2")));
      expect(sameName.code).toBe("storage_conflict");
      const system = yield* fixture.run(
        create("command_3", {
          configRootKind: "system-default",
          executor: "claude-code",
          name: "claude-personal",
        }),
      );
      expect(system).toMatchObject({
        connection: { configRoot: { kind: "system-default" } },
      });
      const secondSystem = yield* Effect.flip(
        fixture.run(
          create("command_4", {
            configRootKind: "system-default",
            executor: "claude-code",
            name: "claude-other",
          }),
        ),
      );
      expect(secondSystem.code).toBe("storage_conflict");
      yield* fixture.run(
        create("command_5", {
          configRootKind: "system-default",
          executor: "codex-cli",
          name: "codex-personal",
        }),
      );
      expect(yield* count(fixture.database, "connections")).toBe(3);
    }).pipe(Effect.scoped),
);

it.effect("changes state with compare-and-set revisions", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    yield* fixture.run(create("command_create"));
    const disabled = yield* fixture.run(
      setState("command_off", "1", "disabled"),
    );
    expect(disabled).toMatchObject({
      connection: { revision: "2", state: "disabled" },
      expectedRevision: "1",
      receipt: { aggregateRevision: "2" },
    });
    const stale = yield* Effect.flip(
      fixture.run(setState("command_stale", "1", "enabled")),
    );
    expect(stale.code).toBe("storage_conflict");
    const missing = yield* Effect.flip(
      fixture.run({
        method: "connection.state.set",
        parameters: {
          commandId: "command_missing",
          connectionId: "connection_missing",
          expectedRevision: "1",
          state: "enabled",
        },
      }),
    );
    expect(missing.code).toBe("resource_not_found");
    expect(
      yield* fixture.operations.readConnection("connection_1"),
    ).toMatchObject({ revision: "2", state: "disabled" });
  }).pipe(Effect.scoped),
);

it.effect("changes the Session cap with compare-and-set revisions", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    yield* fixture.run(create("command_create"));
    const widened = yield* fixture.run(setCapacity("command_cap", "1", 16));
    expect(widened).toMatchObject({
      connection: { maxConcurrentSessions: 16, revision: "2" },
      delivery: "new",
      expectedRevision: "1",
      method: "connection.capacity.set",
      receipt: { aggregateRevision: "2", method: "connection.capacity.set" },
    });
    const replay = yield* fixture.run(setCapacity("command_cap", "1", 16));
    expect(replay).toEqual({ ...widened, delivery: "duplicate" });
    const stale = yield* Effect.flip(
      fixture.run(setCapacity("command_stale", "1", 4)),
    );
    expect(stale.code).toBe("storage_conflict");
    const outOfRange = yield* Effect.flip(
      fixture.run(setCapacity("command_zero", "2", 0)),
    );
    expect(outOfRange.code).toBe("frame_invalid");
    expect(
      yield* fixture.operations.readConnection("connection_1"),
    ).toMatchObject({ maxConcurrentSessions: 16, revision: "2" });
    expect(yield* count(fixture.database, "command_receipts")).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("pages in creation order with an exact cursor", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    yield* Effect.forEach(["a", "b", "c"], (suffix) =>
      fixture.run(create(`command_${suffix}`, { name: `codex-${suffix}` })),
    );
    const first = yield* fixture.run({
      method: "connection.list",
      parameters: { limit: 2 },
    });
    expect(first).toMatchObject({
      items: [{ name: "codex-a" }, { name: "codex-b" }],
      nextCursor: "connection_2",
    });
    const second = yield* fixture.run({
      method: "connection.list",
      parameters: { afterCursor: "connection_2", limit: 2 },
    });
    expect(second).toEqual({
      items: [expect.objectContaining({ name: "codex-c" })],
      method: "connection.list",
    });
    const unknown = yield* Effect.flip(
      fixture.run({
        method: "connection.list",
        parameters: { afterCursor: "connection_missing", limit: 2 },
      }),
    );
    expect(unknown.code).toBe("resource_not_found");
  }).pipe(Effect.scoped),
);

it.effect("storage refuses deletes, identity edits and revision skips", () =>
  Effect.gen(function* () {
    const fixture = yield* connectionFixture;
    yield* fixture.run(create("command_create"));
    const attempts = [
      "DELETE FROM connections",
      "UPDATE connections SET name = 'renamed', revision = revision + 1",
      "UPDATE connections SET config_root_path = '/elsewhere', revision = revision + 1",
      "UPDATE connections SET state = 'disabled', revision = revision + 2",
    ];
    attempts.forEach((sql) => {
      expect(() => {
        fixture.database.exec(sql);
      }).toThrow();
    });
    expect(
      yield* fixture.operations.readConnection("connection_1"),
    ).toMatchObject({ name: "codex-acme", revision: "1", state: "enabled" });
  }).pipe(Effect.scoped),
);

it.effect(
  "journals vendor limit windows once and keeps revisions consistent",
  () =>
    Effect.gen(function* () {
      const fixture = yield* connectionFixture;
      yield* fixture.run(create("command_create"));
      const window = {
        connectionId: "connection_1",
        limitedUntil: "2026-10-03T16:58:17.000Z",
      };
      yield* fixture.operations.recordConnectionLimit(window);
      yield* fixture.operations.recordConnectionLimit(window);
      expect(
        yield* fixture.operations.readConnection("connection_1"),
      ).toMatchObject({ limitedUntil: window.limitedUntil, revision: "2" });
      expect(yield* count(fixture.database, "domain_events")).toBe(2);
      const disabled = yield* fixture.run(
        setState("command_after_limit", "2", "disabled"),
      );
      expect(disabled).toMatchObject({
        connection: { limitedUntil: window.limitedUntil, revision: "3" },
      });
    }).pipe(Effect.scoped),
);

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

it.effect(
  "uses the configured account default and preserves an explicit cap",
  () =>
    Effect.gen(function* () {
      const fixture = yield* connectionFixtureWith(64);
      expect(yield* fixture.run(create("command_configured"))).toMatchObject({
        connection: { maxConcurrentSessions: 64 },
      });
      expect(
        yield* fixture.run(
          create("command_override", {
            maxConcurrentSessions: 3,
            name: "explicit",
          }),
        ),
      ).toMatchObject({ connection: { maxConcurrentSessions: 3 } });
    }).pipe(Effect.scoped),
);
