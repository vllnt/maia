import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Semaphore } from "effect";
import { afterEach, beforeEach } from "vitest";

import { makeMigratedTestDatabase } from "../../testing/database/index.js";
import {
  type FakeGateway,
  type FakeGatewayOptions,
  startFakeGateway,
} from "../../testing/network/index.js";
import { executeConnectionRequest } from "../application.js";
import { makeConnectionDatabaseOperations } from "../database-operations.js";
import {
  gatewayHttpClientLayer,
  makeGatewayFileSecretStore,
  makeGatewayModelsService,
} from "../gateway/index.js";
import type { ConnectionRequest } from "../records/index.js";

/** A made-up gateway key, joined at run time from plainly fake parts so no secret scan reads it as a credential. */
export const KEY = ["gw", "application", "key", "0123456789"].join("_");

let directory = "";
let opened: ReturnType<typeof makeMigratedTestDatabase> | undefined;
let gateway: FakeGateway | undefined;

/** Gives each test a private accounts directory, and closes its database and fake gateway after it. */
export const useApplicationLifecycle = () => {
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
};

export const accountsDirectory = () => join(directory, "accounts");

/** Starts the fake gateway that the lifecycle closes after the test. */
export const startGateway = async (options?: FakeGatewayOptions) => {
  gateway = await startFakeGateway(options);
  return gateway;
};

const openDatabase = () => {
  const database = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
  opened = database;
  return database;
};

export const makeServices = async () => {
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

export type Services = Awaited<ReturnType<typeof makeServices>>;

/** What the Node hands the operations; the secret store is optional there. */
export type NodeServices = Parameters<typeof executeConnectionRequest>[0];

export const run = (services: NodeServices, request: ConnectionRequest) =>
  Effect.runPromise(executeConnectionRequest(services, request));

export const createGateway = (baseUrl: string): ConnectionRequest => ({
  method: "connection.gateway.create",
  parameters: {
    apiKey: KEY,
    baseUrl,
    commandId: "command_gateway",
    name: "gateway",
  },
});

export const allRows = (database: Services["sqlite"]) =>
  ["command_receipts", "domain_events", "connections", "connection_gateways"]
    .flatMap((table) => database.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
    .join("\n");
