import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Redacted, Semaphore } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { type FakeGateway, startFakeGateway } from "../testing/fake-gateway.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";

import { executeConnectionRequest } from "./application.js";
import type { ConnectionRequest } from "./contract.js";
import { makeConnectionDatabaseOperations } from "./database-operations.js";
import {
  GATEWAY_KEY_FILE_NAME,
  gatewayHttpClientLayer,
  makeGatewayFileSecretStore,
  makeGatewayModelsService,
} from "./gateway/index.js";

const KEY = "gw_application_key_0123456789";
let directory = "";
let opened: DatabaseSync | undefined;
let gateway: FakeGateway | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-connection-app-"));
  await mkdir(join(directory, "accounts"), { mode: 0o700 });
});

afterEach(async () => {
  opened?.close();
  opened = undefined;
  await gateway?.close();
  gateway = undefined;
  await rm(directory, { force: true, recursive: true });
});

const accountsDirectory = () => join(directory, "accounts");

const openDatabase = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "1970-01-01T00:00:00.000Z");
  opened = database;
  return database;
};

const makeServices = async () => {
  const database = openDatabase();
  let id = 0;
  const operations = makeConnectionDatabaseOperations({
    accountsDirectory: accountsDirectory(),
    database,
    makeId: () => `connection_${String(++id)}`,
    semaphore: await Effect.runPromise(Semaphore.make(1)),
  });
  const gatewayModels = await Effect.runPromise(
    makeGatewayModelsService().pipe(Effect.provide(gatewayHttpClientLayer)),
  );
  return {
    database: operations,
    gatewayModels,
    profile: "fixture",
    secrets: await Effect.runPromise(
      makeGatewayFileSecretStore(accountsDirectory()).pipe(
        Effect.provide([NodeFileSystem.layer, NodeCrypto.layer]),
      ),
    ),
    sqlite: database,
  };
};

type Services = Awaited<ReturnType<typeof makeServices>>;

const run = (services: Services, request: ConnectionRequest) =>
  Effect.runPromise(executeConnectionRequest(services, request));

const createGateway = (baseUrl: string): ConnectionRequest => ({
  method: "connection.gateway.create",
  parameters: {
    apiKey: KEY,
    baseUrl,
    commandId: "command_gateway",
    name: "gateway",
  },
});

const allRows = (database: DatabaseSync) =>
  ["command_receipts", "domain_events", "connections", "connection_gateways"]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");

describe("connection.gateway.create", () => {
  it("stores the record, then the key in an owner-only file, and replays a retry", async () => {
    const services = await makeServices();
    const created = await run(
      services,
      createGateway("https://gateway.example.com"),
    );
    expect(created).toMatchObject({
      connection: {
        executor: "gateway",
        gateway: { baseUrl: "https://gateway.example.com" },
      },
      delivery: "new",
      keyCustody: "stored",
    });
    const keyPath = join(
      accountsDirectory(),
      "connection_1",
      GATEWAY_KEY_FILE_NAME,
    );
    const metadata = await stat(keyPath);
    expect(metadata.mode & 0o777).toBe(0o600);
    expect(await readFile(keyPath, "utf8")).toBe(`${KEY}\n`);
    expect(JSON.stringify(created)).not.toContain(KEY);
    expect(allRows(services.sqlite)).not.toContain(KEY);
    await expect(
      run(services, createGateway("https://gateway.example.com")),
    ).resolves.toMatchObject({ delivery: "duplicate", keyCustody: "kept" });
  });

  it("lets a retry with the same command id finish a gateway whose key failed to store", async () => {
    const services = await makeServices();
    const root = join(accountsDirectory(), "connection_1");
    await mkdir(root);
    await chmod(root, 0o755);
    await expect(
      run(services, createGateway("https://gateway.example.com")),
    ).rejects.toMatchObject({ code: "storage_failed" });
    expect(allRows(services.sqlite)).toContain("command_gateway");
    expect(allRows(services.sqlite)).not.toContain(KEY);
    await chmod(root, 0o700);
    await expect(
      run(services, createGateway("https://gateway.example.com")),
    ).resolves.toMatchObject({ delivery: "duplicate", keyCustody: "stored" });
    expect(allRows(services.sqlite)).not.toContain(KEY);
    expect(await readFile(join(root, GATEWAY_KEY_FILE_NAME), "utf8")).toBe(
      `${KEY}\n`,
    );
  });

  it("stores the key through the Node's secret store, not in the accounts directory", async () => {
    const memory = makeMemorySecretStore();
    const services = { ...(await makeServices()), secrets: memory };
    await run(services, createGateway("https://gateway.example.com"));
    await expect(
      Effect.runPromise(
        memory.get({
          id: "connection_1",
          name: "gateway-key",
          scope: "connection",
        }),
      ).then(Redacted.value),
    ).resolves.toBe(KEY);
    expect(await readdir(accountsDirectory())).toEqual(["connection_1"]);
    expect(await readdir(join(accountsDirectory(), "connection_1"))).toEqual(
      [],
    );
  });

  it("refuses a key over the store's limit before it creates the record", async () => {
    const services = {
      ...(await makeServices()),
      secrets: { ...makeMemorySecretStore(), maximumBytes: KEY.length - 1 },
    };
    await expect(
      run(services, createGateway("https://gateway.example.com")),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining(`${String(KEY.length - 1)}-byte`),
    });
    expect(allRows(services.sqlite)).toBe("");
  });

  it("creates nothing on a Node without a secret store", async () => {
    const { secrets: _secrets, ...services } = await makeServices();
    await expect(
      Effect.runPromise(
        executeConnectionRequest(
          services,
          createGateway("https://gateway.example.com"),
        ),
      ),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
    expect(allRows(services.sqlite)).toBe("");
  });

  it("refuses vendor sign-in and usage on a gateway", async () => {
    const services = await makeServices();
    await run(services, createGateway("https://gateway.example.com"));
    await expect(
      run(services, {
        method: "connection.login.start",
        parameters: {
          commandId: "command_login",
          connectionId: "connection_1",
          expectedRevision: "1",
          flow: "device-code",
        },
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await expect(
      run(services, {
        method: "connection.usage.show",
        parameters: { connectionId: "connection_1" },
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });
});

describe("connection.models.list", () => {
  it("reads the gateway with the stored key", async () => {
    gateway = await startFakeGateway({
      models: {
        body: JSON.stringify({ data: [{ id: "openai/gpt-5" }] }),
        status: 200,
      },
    });
    const services = await makeServices();
    await run(services, createGateway(gateway.baseUrl));
    await expect(
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId: "connection_1" },
      }),
    ).resolves.toMatchObject({ models: [{ id: "openai/gpt-5" }] });
    expect(gateway.requests.map((request) => request.authorization)).toEqual([
      `Bearer ${KEY}`,
    ]);
  });

  it("refuses a vendor account, a disabled gateway and a Node without a gateway client", async () => {
    const services = await makeServices();
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_vendor",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        name: "codex-1",
      },
    });
    await run(services, createGateway("https://gateway.example.com"));
    const list = (target: Services, connectionId: string) =>
      run(target, {
        method: "connection.models.list",
        parameters: { connectionId },
      });
    await expect(list(services, "connection_1")).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    const { gatewayModels: _models, ...withoutClient } = services;
    await expect(
      Effect.runPromise(
        executeConnectionRequest(withoutClient, {
          method: "connection.models.list",
          parameters: { connectionId: "connection_2" },
        }),
      ),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
    await run(services, {
      method: "connection.state.set",
      parameters: {
        commandId: "command_disable",
        connectionId: "connection_2",
        expectedRevision: "1",
        state: "disabled",
      },
    });
    await expect(list(services, "connection_2")).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });
});
