import { chmod, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { ConfigProvider, Effect, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import { executeConnectionRequest } from "../index.js";
import type { ConnectionRequest } from "../records/index.js";
import {
  accountsDirectory,
  allRows,
  createGateway,
  KEY,
  makeServices,
  run,
  type Services,
  startGateway,
  useApplicationLifecycle,
} from "../testing/application-fixture.js";

import { GATEWAY_KEY_FILE_NAME } from "./secret-file.js";

useApplicationLifecycle();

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
    const gateway = await startGateway({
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
    const gateway = await startGateway();
    const services = await makeServices();
    await run(services, createReferenced(gateway.baseUrl));
    await expect(listModels(services, {})).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringMatching(/'gateway'.*MAIA_GATEWAY_API_KEY/u),
    });
    expect(gateway.requests).toEqual([]);
  });
});
