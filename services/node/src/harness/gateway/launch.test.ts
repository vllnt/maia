import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection } from "@maiaos/protocol";
import { Effect, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeGatewayFileSecretStore,
  storeGatewayKey,
} from "../../connection/gateway/index.js";

import {
  claudeGatewayEnvironment,
  codexGatewayArguments,
  codexGatewayEnvironment,
  GATEWAY_API_KEY_VARIABLE,
  type GatewayLaunch,
  resolveGatewayLaunch,
  resolveProxiedGatewayLaunch,
} from "./launch.js";
import type { GatewayProxy, GatewayProxyRequest } from "./proxy.js";

const KEY = `fake${"0a".repeat(10)}`;
const launch: GatewayLaunch = {
  baseUrl: "https://gateway.example.com/team",
  key: Redacted.make(KEY),
  model: "anthropic/claude-sonnet-4.5",
};
let root = "";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const fileStore = () =>
  Effect.runPromise(
    makeGatewayFileSecretStore(root).pipe(Effect.provide(platform)),
  );

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-gateway-launch-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const gateway = (path: string): Connection => ({
  configRoot: { kind: "maia-managed", path },
  connectionId: "connection_gw",
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: "gateway",
  gateway: { baseUrl: launch.baseUrl },
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "gw",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-02T10:00:00.000Z",
});

describe("gateway launch inputs", () => {
  it("gives Claude the base URL, a bearer token and the model, nothing else", () => {
    expect(Object.fromEntries(claudeGatewayEnvironment(launch))).toEqual(
      Object.fromEntries([
        ["ANTHROPIC_AUTH_TOKEN", KEY],
        ["ANTHROPIC_BASE_URL", launch.baseUrl],
        ["ANTHROPIC_MODEL", launch.model],
      ]),
    );
    const { model: _model, ...withoutModel } = launch;
    expect(
      claudeGatewayEnvironment(withoutModel).map(([name]) => name),
    ).toEqual(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]);
  });

  it("gives Codex a provider by overrides and the key by variable only", () => {
    const overrides = codexGatewayArguments(launch);
    expect(overrides.join(" ")).not.toContain(KEY);
    expect(overrides.filter((_, index) => index % 2 === 1)).toEqual([
      'model_provider="maia-gateway"',
      'model_providers.maia-gateway.name="Maia gateway"',
      'model_providers.maia-gateway.base_url="https://gateway.example.com/team/v1"',
      `model_providers.maia-gateway.env_key="${GATEWAY_API_KEY_VARIABLE}"`,
      'model_providers.maia-gateway.wire_api="responses"',
      `shell_environment_policy.exclude=["${GATEWAY_API_KEY_VARIABLE}"]`,
      'model="anthropic/claude-sonnet-4.5"',
    ]);
    expect(overrides.filter((_, index) => index % 2 === 0)).toEqual(
      Array.from({ length: 7 }, () => "-c"),
    );
    expect(codexGatewayEnvironment(launch)).toEqual([
      [GATEWAY_API_KEY_VARIABLE, KEY],
    ]);
  });

  it("resolves a gateway's stored key with the Session's model", async () => {
    const accountRoot = join(root, "connection_gw");
    await mkdir(accountRoot, { mode: 0o700 });
    await Effect.runPromise(
      storeGatewayKey(accountRoot, Redacted.make(KEY)).pipe(
        Effect.provide(platform),
      ),
    );
    const resolved = await Effect.runPromise(
      resolveGatewayLaunch(
        await fileStore(),
        gateway(accountRoot),
        "openai/gpt-5",
      ),
    );
    expect(resolved?.baseUrl).toBe(launch.baseUrl);
    expect(resolved?.model).toBe("openai/gpt-5");
    expect(resolved === undefined ? "" : Redacted.value(resolved.key)).toBe(
      KEY,
    );
  });

  it("fails closed when the gateway's key is missing", async () => {
    const accountRoot = join(root, "connection_gw");
    await mkdir(accountRoot, { mode: 0o700 });
    await expect(
      Effect.runPromise(
        resolveGatewayLaunch(
          await fileStore(),
          gateway(accountRoot),
          "openai/gpt-5",
        ),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });
});

const PROXY_URL = "http://127.0.0.1:4000";
const TOKEN = "session-token-0123456789";

/** A proxy that records each request and answers with a fixed endpoint. */
const recordingProxy = () => {
  const requests: GatewayProxyRequest[] = [];
  const proxy: GatewayProxy = (request) =>
    Effect.sync(() => {
      requests.push(request);
      return {
        baseUrl: PROXY_URL,
        lost: Effect.never,
        token: Redacted.make(TOKEN),
      };
    });
  return { proxy, requests };
};

const accountWithKey = async () => {
  const accountRoot = join(root, "connection_gw");
  await mkdir(accountRoot, { mode: 0o700 });
  await Effect.runPromise(
    storeGatewayKey(accountRoot, Redacted.make(KEY)).pipe(
      Effect.provide(platform),
    ),
  );
  return gateway(accountRoot);
};

const proxiedLaunch = async (
  connection: Connection,
  gatewayProxy?: GatewayProxy,
) => {
  const secrets = await fileStore();
  return Effect.runPromise(
    Effect.scoped(
      resolveProxiedGatewayLaunch(connection, {
        activation: { executor: { model: "openai/gpt-5" }, sessionId: "s_1" },
        dependencies: { gatewayProxy, secrets },
      }),
    ),
  );
};

describe("a proxied gateway launch", () => {
  it("hands the executor the proxy's address and token, and the key to the proxy alone", async () => {
    const recording = recordingProxy();
    const resolved = await proxiedLaunch(
      await accountWithKey(),
      recording.proxy,
    );
    expect(resolved?.baseUrl).toBe(PROXY_URL);
    expect(resolved?.upstream).toBe(launch.baseUrl);
    expect(resolved?.model).toBe("openai/gpt-5");
    expect(resolved === undefined ? "" : Redacted.value(resolved.key)).toBe(
      TOKEN,
    );
    expect(
      recording.requests.map(({ access, connection, sessionId }) => [
        access.baseUrl,
        Redacted.value(access.key),
        connection.connectionId,
        sessionId,
      ]),
    ).toEqual([[launch.baseUrl, KEY, "connection_gw", "s_1"]]);
  });

  it("refuses a gateway Session on a Node without a proxy", async () => {
    await expect(proxiedLaunch(await accountWithKey())).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("model proxy"),
    });
  });

  it("reads the key before it starts a proxy, so a missing key starts none", async () => {
    const accountRoot = join(root, "connection_gw");
    await mkdir(accountRoot, { mode: 0o700 });
    const recording = recordingProxy();
    await expect(
      proxiedLaunch(gateway(accountRoot), recording.proxy),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(recording.requests).toEqual([]);
  });

  it("starts no proxy for a vendor account", async () => {
    const recording = recordingProxy();
    const vendor: Connection = { ...gateway(root), executor: "codex-cli" };
    expect(await proxiedLaunch(vendor, recording.proxy)).toBeUndefined();
    expect(recording.requests).toEqual([]);
  });
});
