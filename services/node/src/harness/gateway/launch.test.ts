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
} from "./launch.js";

const KEY = "gw_launch_key_0123456789";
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
