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
import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Redacted,
  Semaphore,
} from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ExecutorRuntimeService } from "../harness/conversation/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { makeTelemetryLayer } from "../telemetry/index.js";
import { makeMigratedTestDatabase } from "../testing/database.js";
import {
  steerUnsupported,
  testExecutorRegistry,
} from "../testing/executor-registry.js";
import { type FakeGateway, startFakeGateway } from "../testing/fake-gateway.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";

import { executeConnectionRequest } from "./application.js";
import { makeConnectionDatabaseOperations } from "./database-operations.js";
import {
  GATEWAY_KEY_FILE_NAME,
  gatewayHttpClientLayer,
  makeGatewayFileSecretStore,
  makeGatewayModelsService,
} from "./gateway/index.js";
import type { ConnectionRequest } from "./records/index.js";
import { seedEndedTurn } from "./testing/ended-turn.js";
import type { ConnectionUsageService } from "./usage/index.js";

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
  const database = makeMigratedTestDatabase("1970-01-01T00:00:00.000Z");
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

/** What the Node hands the operations; the secret store is optional there. */
type NodeServices = Parameters<typeof executeConnectionRequest>[0];

const run = (services: NodeServices, request: ConnectionRequest) =>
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

  it("offers Claude Code's declared models and asks a Codex account's CLI for its own", async () => {
    const asked: string[] = [];
    const services: NodeServices = {
      ...(await makeServices()),
      connectionUsage: {
        completeLogin: () => Effect.die("A model list finishes no login."),
        endLogin: () => Effect.void,
        listModels: (connection) =>
          Effect.sync(() => {
            asked.push(connection.connectionId);
            return {
              connectionId: connection.connectionId,
              format: "executor",
              method: "connection.models.list",
              models: [{ displayName: "GPT-5.5", id: "gpt-5.5" }],
              omitted: 0,
              truncated: false,
            } as const;
          }),
        refresh: () => Effect.die("A model list reads no usage."),
        startLogin: () => Effect.die("A model list starts no login."),
        withLoginLock: (_connectionId, effect) => effect,
      },
    };
    const vendor = (
      executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
      name: string,
    ) =>
      run(services, {
        method: "connection.create",
        parameters: {
          commandId: `command_${name}`,
          configRootKind: "maia-managed",
          executor,
          name,
        },
      });
    await vendor(EXECUTOR_IDS.claudeCode, "claude-1");
    await vendor(EXECUTOR_IDS.codex, "codex-1");
    const list = (connectionId: string) =>
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId },
      });
    await expect(list("connection_1")).resolves.toEqual({
      connectionId: "connection_1",
      format: "declared",
      method: "connection.models.list",
      models: [
        { displayName: "Opus", id: "opus" },
        { displayName: "Sonnet", id: "sonnet" },
        { displayName: "Haiku", id: "haiku" },
      ],
      omitted: 0,
      truncated: false,
    });
    await expect(list("connection_2")).resolves.toMatchObject({
      format: "executor",
      models: [{ id: "gpt-5.5" }],
    });
    expect(asked).toEqual(["connection_2"]);
  });

  it("leaves out a model a Session on the account last saw refused", async () => {
    const base = await makeServices();
    const services: NodeServices = {
      ...base,
      connectionUsage: {
        completeLogin: () => Effect.die("A model list finishes no login."),
        endLogin: () => Effect.void,
        listModels: (connection) =>
          Effect.succeed({
            connectionId: connection.connectionId,
            format: "executor",
            method: "connection.models.list",
            models: [
              { id: "gpt-5.5" },
              { id: "claude-opus-4-6" },
              { id: "grok-4.5" },
            ],
            omitted: 1,
            truncated: false,
          } as const),
        refresh: () => Effect.die("A model list reads no usage."),
        startLogin: () => Effect.die("A model list starts no login."),
        withLoginLock: (_connectionId, effect) => effect,
      },
    };
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    seedEndedTurn(base.sqlite, {
      connectionId: "connection_1",
      failureCode: "model_rejected",
      model: "gpt-5.5",
    });
    await expect(
      run(services, {
        method: "connection.models.list",
        parameters: { connectionId: "connection_1" },
      }),
    ).resolves.toMatchObject({
      models: [{ id: "claude-opus-4-6" }, { id: "grok-4.5" }],
      omitted: 1,
    });
  });

  it("refuses a disabled account, a Codex account on a Node that cannot ask Codex, and a Node without a gateway client", async () => {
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
      code: "command_not_implemented",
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

const withEnvironment = (environment: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment }));

const createReferenced = (
  baseUrl: string,
  apiKeyEnvironment = "MAIA_GATEWAY_API_KEY",
): ConnectionRequest => ({
  method: "connection.gateway.create",
  parameters: {
    apiKeyEnv: apiKeyEnvironment,
    baseUrl,
    commandId: "command_gateway",
    name: "gateway",
  },
});

const listModels = (services: Services, environment: Record<string, string>) =>
  Effect.runPromise(
    executeConnectionRequest(services, {
      method: "connection.models.list",
      parameters: { connectionId: "connection_1" },
    }).pipe(Effect.provide(withEnvironment(environment))),
  );

describe("connection.gateway.create with a key by reference", () => {
  it("records the variable name and keeps no key, even on a Node with no secret store", async () => {
    const { secrets: _secrets, ...services } = await makeServices();
    const created = await run(
      services,
      createReferenced("https://gateway.example.com"),
    );
    expect(created).toMatchObject({
      connection: {
        executor: "gateway",
        gateway: {
          baseUrl: "https://gateway.example.com",
          keyEnv: "MAIA_GATEWAY_API_KEY",
        },
      },
      delivery: "new",
      keyCustody: "referenced",
    });
    expect(await readdir(join(accountsDirectory(), "connection_1"))).toEqual(
      [],
    );
    await expect(
      run(services, createReferenced("https://gateway.example.com")),
    ).resolves.toMatchObject({
      delivery: "duplicate",
      keyCustody: "referenced",
    });
    await expect(
      run(services, {
        method: "connection.show",
        parameters: { connectionId: "connection_1" },
      }),
    ).resolves.toMatchObject({
      connection: { gateway: { keyEnv: "MAIA_GATEWAY_API_KEY" } },
    });
  });

  it("treats another variable under the same command id as another request", async () => {
    const services = await makeServices();
    await run(services, createReferenced("https://gateway.example.com"));
    await expect(
      run(
        services,
        createReferenced(
          "https://gateway.example.com",
          "MAIA_GATEWAY_API_KEY_TEAM_B",
        ),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
  });

  it("reads the gateway with the key from the variable at the call and copies it nowhere", async () => {
    gateway = await startFakeGateway({
      models: {
        body: JSON.stringify({ data: [{ id: "openai/gpt-5" }] }),
        status: 200,
      },
    });
    const services = await makeServices();
    await run(services, createReferenced(gateway.baseUrl));
    await expect(
      listModels(services, { ["MAIA_GATEWAY_API_KEY"]: KEY }),
    ).resolves.toMatchObject({ models: [{ id: "openai/gpt-5" }] });
    expect(gateway.requests.map((request) => request.authorization)).toEqual([
      `Bearer ${KEY}`,
    ]);
    expect(allRows(services.sqlite)).not.toContain(KEY);
    expect(await readdir(join(accountsDirectory(), "connection_1"))).toEqual(
      [],
    );
  });

  it("refuses a gateway whose variable is not set before it sends a request, naming the Connection", async () => {
    gateway = await startFakeGateway();
    const services = await makeServices();
    await run(services, createReferenced(gateway.baseUrl));
    await expect(listModels(services, {})).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringMatching(/'gateway'.*MAIA_GATEWAY_API_KEY/u),
    });
    expect(gateway.requests).toEqual([]);
  });
});

const idleRuntime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("An executors read never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const executors = testExecutorRegistry({
  [EXECUTOR_IDS.claudeCode]: idleRuntime,
  [EXECUTOR_IDS.codex]: idleRuntime,
});

const createAccount = (
  name: string,
  executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
): ConnectionRequest => ({
  method: "connection.create",
  parameters: {
    commandId: `command_${name}`,
    configRootKind: "maia-managed",
    executor,
    name,
  },
});

/** Two accounts of one executor and one of another, beside a gateway. A probe read the first and met no login on the second. */
const makeExecutorsServices = async () => {
  const services = await makeServices();
  await run(services, createAccount("team-a", EXECUTOR_IDS.codex));
  await run(services, createAccount("team-b", EXECUTOR_IDS.codex));
  await run(services, createAccount("team-c", EXECUTOR_IDS.claudeCode));
  await run(services, createGateway("https://gateway.example.com"));
  const checkedAt = "2026-11-01T10:00:00.000Z";
  await Effect.runPromise(
    services.database.recordConnectionUsage("connection_1", {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          usedPercent: 42,
          windowMinutes: 300,
        },
      ],
    }),
  );
  await Effect.runPromise(
    services.database.recordConnectionUsage("connection_2", {
      checkedAt,
      unavailable: { reason: "signed_out" },
      windows: [],
    }),
  );
  return { ...services, executors };
};

describe("connection.executors.list", () => {
  it("lists each executor's capabilities and both of its accounts with login state and usage", async () => {
    const services = await makeExecutorsServices();
    const listed = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    if (listed.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(listed.executors.map(({ executor }) => executor)).toEqual([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
    ]);
    const [claude, codex] = listed.executors;
    expect(codex?.capabilities).toEqual([
      "interrupt",
      "policyEnforcement",
      "queue",
      "turnStart",
    ]);
    expect(codex?.connections.map(({ connection }) => connection.name)).toEqual(
      ["team-a", "team-b"],
    );
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-out",
    ]);
    expect(codex?.connections[0]?.connection.usage?.windows).toEqual([
      { id: "five_hour", kind: "session", usedPercent: 42, windowMinutes: 300 },
    ]);
    expect(codex?.connections.map(({ models }) => models)).toEqual([[], []]);
    expect(claude?.connections.map(({ login }) => login)).toEqual(["unknown"]);
    expect(JSON.stringify(listed)).not.toContain("gateway.example.com");
  });

  it("refuses on a Node with no executor registry", async () => {
    const { executors: _registry, ...withoutRegistry } =
      await makeExecutorsServices();
    await expect(
      run(withoutRegistry, {
        method: "connection.executors.list",
        parameters: {},
      }),
    ).rejects.toMatchObject({ code: "command_not_implemented" });
  });
});

/** A vendor adapter double: every account answers with one new reading, and the double notes each read. */
const vendorDouble = (read: string[]): ConnectionUsageService => ({
  completeLogin: () => Effect.die("An executors read never finishes a login."),
  endLogin: () => Effect.void,
  listModels: () => Effect.die("An executors read never lists models."),
  refresh: (connection) =>
    Effect.sync(() => {
      read.push(connection.connectionId);
      return {
        checkedAt: "2026-11-02T10:00:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            usedPercent: 61,
            windowMinutes: 300,
          },
        ],
      };
    }),
  startLogin: () => Effect.die("An executors read never starts a login."),
  withLoginLock: (_connectionId, effect) => effect,
});

describe("connection.executors.list with refresh", () => {
  it("reads every vendor account once, stores the readings and leaves a gateway alone", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    const refreshed = await run(services, {
      method: "connection.executors.list",
      parameters: { refresh: true },
    });
    if (refreshed.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(read.toSorted()).toEqual([
      "connection_1",
      "connection_2",
      "connection_3",
    ]);
    const [claude, codex] = refreshed.executors;
    expect(
      codex?.connections.map(({ connection }) => connection.usage?.checkedAt),
    ).toEqual(["2026-11-02T10:00:00.000Z", "2026-11-02T10:00:00.000Z"]);
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-in",
    ]);
    expect(claude?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
    ]);
  });

  it("keeps the new readings for a later read that asks for none", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    await run(services, {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex, refresh: true },
    });
    expect(read.toSorted()).toEqual(["connection_1", "connection_2"]);
    const later = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    if (later.method !== "connection.executors.list")
      throw new Error("A list result was expected.");
    expect(read).toHaveLength(2);
    const [claude, codex] = later.executors;
    expect(
      codex?.connections.map(
        ({ connection }) => connection.usage?.windows[0]?.usedPercent,
      ),
    ).toEqual([61, 61]);
    expect(codex?.connections.map(({ login }) => login)).toEqual([
      "signed-in",
      "signed-in",
    ]);
    expect(claude?.connections.map(({ login }) => login)).toEqual(["unknown"]);
  });

  it("reads no vendor when the request does not ask for it", async () => {
    const read: string[] = [];
    const services = {
      ...(await makeExecutorsServices()),
      connectionUsage: vendorDouble(read),
    };
    await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    await run(services, {
      method: "connection.executors.list",
      parameters: { refresh: false },
    });
    expect(read).toEqual([]);
  });
});

describe("connection.executors.show", () => {
  it("shows one executor with the same entry the list reports", async () => {
    const services = await makeExecutorsServices();
    const listed = await run(services, {
      method: "connection.executors.list",
      parameters: {},
    });
    const shown = await run(services, {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex },
    });
    if (
      listed.method !== "connection.executors.list" ||
      shown.method !== "connection.executors.show"
    )
      throw new Error("A list and a show result were expected.");
    expect(shown.executor).toEqual(listed.executors[1]);
    expect(shown.executor.connections).toHaveLength(2);
  });

  it("names an executor the registry does not hold", async () => {
    const services = await makeExecutorsServices();
    await expect(
      run(services, {
        method: "connection.executors.show",
        parameters: { executor: "unknown-executor" },
      }),
    ).rejects.toMatchObject({
      code: "resource_not_found",
      message: "The unknown-executor executor is not registered on this node.",
    });
  });
});

const PASTED_CODE = "pasted-one-time-code_0123456789";

type SignInSeen = {
  readonly codes: string[];
  readonly ended: string[];
  readonly flows: string[];
  /** Each vendor call, marked with whether it ran inside the account's sign-in lock. */
  readonly locked: string[];
};

/** A CLI that holds the code until the test lets it answer. */
type SignInGate = {
  readonly entered: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
};

const waitAt = (gate: SignInGate | undefined) =>
  gate === undefined
    ? Effect.void
    : Deferred.done(gate.entered, Exit.void).pipe(
        Effect.andThen(Deferred.await(gate.release)),
      );

/** A vendor sign-in double: Claude's link on start, and the CLI's verdict on the code. */
const signInDouble = (
  finishes: boolean,
  seen: SignInSeen,
  gate?: SignInGate,
): ConnectionUsageService => ({
  completeLogin: (_connection, loginId, authorizationCode) =>
    Effect.suspend(() => {
      seen.locked.push("complete");
      seen.codes.push(`${loginId}:${Redacted.value(authorizationCode)}`);
      return finishes
        ? waitAt(gate)
        : Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              "Claude Code could not finish sign-in. Start sign-in again.",
            ),
          );
    }),
  endLogin: (_connection, loginId) =>
    Effect.sync(() => {
      seen.ended.push(loginId);
    }),
  listModels: () => Effect.die("A sign-in lists no models."),
  refresh: () => Effect.die("A sign-in reads no usage."),
  startLogin: (_connection, flow) =>
    Effect.sync(() => {
      seen.locked.push("start");
      seen.flows.push(flow);
      return {
        authUrl: "https://claude.com/cai/oauth/authorize?code=true",
        expiresAt: "1970-01-01T00:15:00.000Z",
        loginId: "login_01",
      };
    }),
  withLoginLock: (connectionId, effect) =>
    Effect.sync(() => {
      seen.locked.push(`enter:${connectionId}`);
    }).pipe(
      Effect.andThen(effect),
      Effect.ensuring(
        Effect.sync(() => {
          seen.locked.push(`leave:${connectionId}`);
        }),
      ),
    ),
});

const signInServices = async (finishes = true, gate?: SignInGate) => {
  const seen: SignInSeen = { codes: [], ended: [], flows: [], locked: [] };
  const services = {
    ...(await makeServices()),
    connectionUsage: signInDouble(finishes, seen, gate),
  };
  await run(services, {
    method: "connection.create",
    parameters: {
      commandId: "command_claude",
      configRootKind: "maia-managed",
      executor: EXECUTOR_IDS.claudeCode,
      name: "claude-1",
    },
  });
  return { seen, services };
};

const startPasted = (services: NodeServices, commandId = "command_start") =>
  run(services, {
    method: "connection.login.start",
    parameters: {
      commandId,
      connectionId: "connection_1",
      expectedRevision: "1",
      flow: "pasted-code",
    },
  });

const completeRequest = (
  parameters: {
    readonly authorizationCode?: string;
    readonly expectedRevision?: string;
  } = {},
): ConnectionRequest => ({
  method: "connection.login.complete",
  parameters: {
    authorizationCode: parameters.authorizationCode ?? PASTED_CODE,
    commandId: "command_complete",
    connectionId: "connection_1",
    expectedRevision: parameters.expectedRevision ?? "2",
    loginId: "login_01",
  },
});

const completeWith = (
  services: NodeServices,
  parameters: Parameters<typeof completeRequest>[0] = {},
) => run(services, completeRequest(parameters));

const commandRow = (database: DatabaseSync, commandId: string) =>
  database
    .prepare("SELECT * FROM command_receipts WHERE command_id = ?")
    .get(commandId);

describe("connection.login.complete", () => {
  it("records a Claude Code sign-in the CLI finished, keeps no trace of the code and replays a retry", async () => {
    const { seen, services } = await signInServices();
    await expect(startPasted(services)).resolves.toMatchObject({
      connection: { revision: "2" },
      login: { authUrl: "https://claude.com/cai/oauth/authorize?code=true" },
    });
    const finished = await completeWith(services);
    expect(finished).toMatchObject({
      commandId: "command_complete",
      connection: { connectionId: "connection_1", revision: "3" },
      delivery: "new",
      expectedRevision: "2",
      method: "connection.login.complete",
      receipt: {
        aggregateRevision: "3",
        method: "connection.login.complete",
        target: { id: "connection_1", type: "connection" },
      },
    });
    // Each vendor call runs inside the account's sign-in lock.
    expect(seen).toEqual({
      codes: [`login_01:${PASTED_CODE}`],
      ended: [],
      flows: ["pasted-code"],
      locked: [
        "enter:connection_1",
        "start",
        "leave:connection_1",
        "enter:connection_1",
        "complete",
        "leave:connection_1",
      ],
    });
    expect(JSON.stringify(finished)).not.toContain(PASTED_CODE);
    expect(allRows(services.sqlite)).not.toContain(PASTED_CODE);
    expect(allRows(services.sqlite)).toContain("connection.login.completed");
    expect(
      JSON.stringify(commandRow(services.sqlite, "command_complete")),
    ).not.toContain(PASTED_CODE);
    await expect(completeWith(services)).resolves.toMatchObject({
      connection: { revision: "3" },
      delivery: "duplicate",
    });
    expect(seen.codes).toHaveLength(1);
  });

  it("records nothing when the CLI cannot finish sign-in", async () => {
    const { seen, services } = await signInServices(false);
    await startPasted(services);
    const before = allRows(services.sqlite);
    await expect(completeWith(services)).rejects.toMatchObject({
      code: "configuration_invalid",
      message: "Claude Code could not finish sign-in. Start sign-in again.",
    });
    expect(allRows(services.sqlite)).toBe(before);
    expect(commandRow(services.sqlite, "command_complete")).toBeUndefined();
    expect(seen.codes).toHaveLength(1);
  });

  it("refuses a stale revision and a Codex account before the code reaches a CLI", async () => {
    const { seen, services } = await signInServices();
    await startPasted(services);
    await expect(
      completeWith(services, { expectedRevision: "1" }),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    await expect(
      run(services, {
        method: "connection.login.complete",
        parameters: {
          authorizationCode: PASTED_CODE,
          commandId: "command_codex_complete",
          connectionId: "connection_2",
          expectedRevision: "1",
          loginId: "login_01",
        },
      }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(seen.codes).toEqual([]);
  });

  it("records a sign-in whose caller went away while the CLI took the code, so a retry replays it", async () => {
    const gate: SignInGate = {
      entered: Deferred.makeUnsafe(),
      release: Deferred.makeUnsafe(),
    };
    const { seen, services } = await signInServices(true, gate);
    await startPasted(services);
    await Effect.runPromise(
      Effect.gen(function* () {
        const completing = yield* Effect.forkChild(
          executeConnectionRequest(services, completeRequest()),
        );
        yield* Deferred.await(gate.entered);
        const interrupting = yield* Effect.forkChild(
          Fiber.interrupt(completing),
        );
        // The interruption reaches the waiting completion before the CLI answers.
        yield* Effect.forEach(
          Array.from({ length: 50 }),
          () => Effect.yieldNow,
          {
            discard: true,
          },
        );
        yield* Deferred.done(gate.release, Exit.void);
        yield* Fiber.join(interrupting);
      }),
    );
    expect(commandRow(services.sqlite, "command_complete")).toBeDefined();
    await expect(completeWith(services)).resolves.toMatchObject({
      connection: { revision: "3" },
      delivery: "duplicate",
    });
    expect(seen.codes).toHaveLength(1);
  });

  it("takes no sign-in lock for an account the Node does not hold", async () => {
    const { seen, services } = await signInServices();
    const missing = { connectionId: "connection_missing" };
    await expect(
      run(services, {
        method: "connection.login.start",
        parameters: {
          commandId: "command_missing_start",
          expectedRevision: "1",
          flow: "pasted-code",
          ...missing,
        },
      }),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    const request = completeRequest();
    await expect(
      run(services, {
        ...request,
        parameters: { ...request.parameters, ...missing },
      } as ConnectionRequest),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    expect(seen.locked).toEqual([]);
  });
});

/** The journal refuses the next login record as if the account had changed meanwhile. */
const refusingRecords = (services: NodeServices): NodeServices => ({
  ...services,
  database: {
    ...services.database,
    recordConnectionLogin: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The connection changed since the expected revision.",
          true,
        ),
      ),
  },
});

describe("connection.login journal refusals", () => {
  it("ends a new sign-in whose start the journal refuses", async () => {
    const { seen, services } = await signInServices();
    await expect(startPasted(refusingRecords(services))).rejects.toMatchObject({
      code: "storage_conflict",
    });
    expect(seen.ended).toEqual(["login_01"]);
  });

  it("says a finished sign-in stands when the account changed while it waited", async () => {
    const { services } = await signInServices();
    await startPasted(services);
    await expect(completeWith(refusingRecords(services))).rejects.toMatchObject(
      {
        code: "storage_conflict",
        message:
          "Claude Code signed in, but the account changed while it waited: reload the account; it needs no new sign-in.",
      },
    );
  });
});

describe("connection.login.complete telemetry", () => {
  it("leaves the code out of every log annotation and span attribute, even when the request is recorded whole", async () => {
    const { services } = await signInServices();
    await startPasted(services);
    const lines: string[] = [];
    const parameters = {
      authorizationCode: PASTED_CODE,
      commandId: "command_complete",
      connectionId: "connection_1",
      expectedRevision: "2",
      loginId: "login_01",
    };
    await Effect.runPromise(
      executeConnectionRequest(services, {
        method: "connection.login.complete",
        parameters,
      }).pipe(
        Effect.tap(() => Effect.logInfo("connection.request", parameters)),
        Effect.annotateLogs(parameters),
        Effect.withSpan("connection.request", { attributes: parameters }),
        Effect.provide(
          makeTelemetryLayer({
            component: "test",
            flushWindow: "1 hour",
            write: (batch) =>
              Effect.sync(() => {
                lines.push(...batch);
              }),
          }),
        ),
        Effect.scoped,
      ),
    );
    const written = lines.join("\n");
    expect(written).toContain("connection.request");
    expect(written).toContain("[REDACTED]");
    expect(written).not.toContain(PASTED_CODE);
  });
});

describe("connection.login.start flows", () => {
  it("lets Claude Code sign in with a pasted code alone and Codex never with one", async () => {
    const { seen, services } = await signInServices();
    await Promise.all(
      (["browser", "device-code"] as const).map((flow) =>
        expect(
          run(services, {
            method: "connection.login.start",
            parameters: {
              commandId: `command_${flow}`,
              connectionId: "connection_1",
              expectedRevision: "1",
              flow,
            },
          }),
        ).rejects.toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining("pasted-code"),
        }),
      ),
    );
    await run(services, {
      method: "connection.create",
      parameters: {
        commandId: "command_codex",
        configRootKind: "maia-managed",
        executor: EXECUTOR_IDS.codex,
        name: "codex-1",
      },
    });
    await expect(
      run(services, {
        method: "connection.login.start",
        parameters: {
          commandId: "command_codex_pasted",
          connectionId: "connection_2",
          expectedRevision: "1",
          flow: "pasted-code",
        },
      }),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message:
        "A Codex account signs in with the browser or device-code flow, not pasted-code.",
    });
    expect(seen.flows).toEqual([]);
  });
});
