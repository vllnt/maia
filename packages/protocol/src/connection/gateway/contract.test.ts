import { describe, expect, it } from "vitest";

import { coordinatorToolDefinitions } from "../../coordinator-tool/index.js";
import { agentExposureOf } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../../local-node/index.js";
import { sessionCreateParametersSchema } from "../../session/index.js";
import { connectionSchema } from "../index.js";
import {
  connectionGatewayCreateParametersSchema as gatewayCreate,
  connectionGatewayCreateResultSchema as gatewayCreateResult,
  connectionModelsListParametersSchema as modelsList,
  connectionModelsListResultSchema as modelsListResult,
  isConnectionName,
} from "../index.js";

import {
  connectionModelIdSchema as modelId,
  isEndpointBaseUrl,
  isGatewayKeyEnvironment,
  isLoopbackGatewayBaseUrl,
  MAX_CONNECTION_MODELS,
} from "./contract.js";

const nil: null = JSON.parse("null");
const gateway = {
  configRoot: {
    kind: "maia-managed",
    path: "/Users/example/.maia/accounts/connection_gw",
  },
  connectionId: "connection_gw",
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: "gateway",
  gateway: { baseUrl: "https://ai-gateway.vercel.sh" },
  limitedUntil: nil,
  maxConcurrentSessions: 4,
  name: "vercel",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-02T10:00:00.000Z",
} as const;
const creation = {
  apiKey: "vck_0123456789abcdef",
  baseUrl: "https://ai-gateway.vercel.sh",
  commandId: "command_gw",
  name: "vercel",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_gw",
  createdAt: "2026-10-02T10:00:00.000Z",
  eventCursor: "9",
  method: "connection.gateway.create",
  receiptId: "receipt_gw",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "connection_gw", type: "connection" },
  updatedAt: "2026-10-02T10:00:00.000Z",
} as const;

const acceptsBaseUrl = (baseUrl: string): boolean =>
  gatewayCreate.safeParse({ ...creation, baseUrl }).success;

describe("gateway base URLs", () => {
  it("accepts https and loopback http roots in canonical form", () => {
    [
      "https://ai-gateway.vercel.sh",
      "https://openrouter.ai/api",
      "https://gateway.example.com:8443/team/a",
      "http://localhost:8317",
      "http://127.0.0.1:8317",
      "http://127.10.0.1",
      "http://[::1]:4000",
    ].forEach((baseUrl) => {
      expect(acceptsBaseUrl(baseUrl)).toBe(true);
    });
  });

  it("rejects plain http beyond loopback, credentials and hostile forms", () => {
    [
      "http://gateway.example.com",
      "http://localhost.evil.example",
      "http://127.0.0.1.evil.example",
      "http://[::ffff:127.0.0.1]",
      "http://0x7f000001",
      "https://user:secret@gateway.example.com",
      "https://:secret@gateway.example.com",
      "https://gateway.example.com/?key=secret",
      "https://gateway.example.com/#fragment",
      "https://gateway.example.com/",
      "https://gateway.example.com/v1/",
      "https://gateway.example.com/v1",
      "https://openrouter.ai/api/v1",
      "https://Gateway.Example.com",
      "https://gateway.example.com:443",
      "https://gateway.example.com/a/../b",
      "https://gateway.example.com/a b",
      "https://gateway.example.com\n.evil",
      "https://gateway.example.com\u0000",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://gateway.example.com",
      "gateway.example.com",
      "",
      `https://gateway.example.com/${"a".repeat(2048)}`,
    ].forEach((baseUrl) => {
      expect(acceptsBaseUrl(baseUrl)).toBe(false);
    });
  });
});

describe("endpoint base URLs", () => {
  it("shares the gateway rule and accepts a trailing /v1 the gateway refuses", () => {
    [
      "https://proxy.example.test:8317/v1",
      "https://openrouter.ai/api/v1",
      "http://127.0.0.1:8317/v1",
    ].forEach((baseUrl) => {
      expect([isEndpointBaseUrl(baseUrl), acceptsBaseUrl(baseUrl)]).toEqual([
        true,
        false,
      ]);
    });
    expect(isEndpointBaseUrl("https://proxy.example.test")).toBe(true);
  });

  it("refuses everything else the gateway refuses", () => {
    [
      "http://proxy.example.test",
      "https://user:secret@proxy.example.test",
      "https://proxy.example.test/?key=secret",
      "https://proxy.example.test/#fragment",
      "https://proxy.example.test/v1/",
      "https://proxy.example.test\u0000",
      `https://proxy.example.test/${"a".repeat(2048)}`,
    ].forEach((baseUrl) => {
      expect(isEndpointBaseUrl(baseUrl)).toBe(false);
    });
  });
});

describe("what a paired client may name (D-356)", () => {
  it("accepts a gateway on the Node's loopback alone, over http or https", () => {
    [
      "http://127.0.0.1:8080",
      "https://127.0.0.1:8443/openai",
      "http://localhost:8080",
      "http://[::1]:8080",
    ].forEach((baseUrl) => {
      expect(isLoopbackGatewayBaseUrl(baseUrl), baseUrl).toBe(true);
    });
    [
      "https://gateway.example.com",
      "https://127.0.0.1.example.com",
      "https://localhost.example.com",
      "http://127.0.0.1:8080/v1",
      "http://192.0.2.1:8080",
      "not a url",
    ].forEach((baseUrl) => {
      expect(isLoopbackGatewayBaseUrl(baseUrl), baseUrl).toBe(false);
    });
  });

  it("checks a Connection name and a key variable as the request schema does", () => {
    expect(["gateway-1", "a"].map(isConnectionName)).toEqual([true, true]);
    expect(
      ["Gateway", "1gw", "", "a".repeat(64)].map(isConnectionName),
    ).toEqual([false, false, false, false]);
    expect(
      ["MAIA_GATEWAY_API_KEY", "MAIA_GATEWAY_API_KEY_TEAM_B"].map(
        isGatewayKeyEnvironment,
      ),
    ).toEqual([true, true]);
    expect(
      [
        "PATH",
        "MAIA_GATEWAY_API_KEY_team",
        `MAIA_GATEWAY_API_KEY_${"A".repeat(44)}`,
      ].map(isGatewayKeyEnvironment),
    ).toEqual([false, false, false]);
  });
});

describe("gateway records", () => {
  it("accepts a gateway with its base URL and a Maia-managed root", () => {
    expect(connectionSchema.parse(gateway)).toEqual(gateway);
  });

  it("rejects gateways without a URL, vendor accounts with one, and stored keys", () => {
    const { gateway: _url, ...withoutUrl } = gateway;
    [
      withoutUrl,
      { ...gateway, executor: "codex-cli" },
      { ...gateway, configRoot: { kind: "system-default" } },
      { ...gateway, limitedUntil: "2026-10-03T00:00:00.000Z" },
      {
        ...gateway,
        usage: { checkedAt: gateway.createdAt, windows: [] },
      },
      {
        ...gateway,
        gateway: { apiKey: "vck_secret", baseUrl: "https://example.com" },
      },
      { ...gateway, gateway: { baseUrl: "http://gateway.example.com" } },
    ].forEach((value) => {
      expect(connectionSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("gateway requests", () => {
  it("parses a gateway creation and a models read", () => {
    expect(gatewayCreate.parse(creation)).toEqual(creation);
    expect(
      gatewayCreate.parse({ ...creation, maxConcurrentSessions: 8 }),
    ).toMatchObject({ maxConcurrentSessions: 8 });
    expect(modelsList.parse({ connectionId: "connection_gw" })).toEqual({
      connectionId: "connection_gw",
    });
  });

  it("rejects short, multi-line or spaced keys and caller-chosen paths", () => {
    [
      { ...creation, apiKey: "short" },
      { ...creation, apiKey: "vck_0123456789\nabcdef" },
      { ...creation, apiKey: "vck 0123456789abcdef" },
      { ...creation, apiKey: "x".repeat(4097) },
      { ...creation, configRoot: { kind: "maia-managed", path: "/tmp/x" } },
      { ...creation, executor: "claude-code" },
      { ...creation, maxConcurrentSessions: 65 },
      { ...creation, name: "Vercel" },
    ].forEach((value) => {
      expect(gatewayCreate.safeParse(value).success).toBe(false);
    });
    expect(
      modelsList.safeParse({ connectionId: "connection_gw", limit: 5 }).success,
    ).toBe(false);
  });

  it("is a human-only receipted mutation beside a read the MCP may list", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "connection.gateway.create",
        parameters: creation,
      }).success,
    ).toBe(true);
    expect(agentExposureOf("connection.gateway.create").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("connection.models.list").access).toBe(
      "unsupported",
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("connection.gateway.create");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("connection.models.list");
    const tools = coordinatorToolDefinitions();
    expect(
      tools.find((tool) => tool.operation === "connection.models.list"),
    ).toMatchObject({ readOnly: true });
    const operations: readonly string[] = tools.map((tool) => tool.operation);
    expect(operations).not.toContain("connection.gateway.create");
  });
});

describe("gateway results", () => {
  it("binds the creation receipt to the new gateway record", () => {
    const created = {
      commandId: "command_gw",
      connection: gateway,
      delivery: "new",
      keyCustody: "stored",
      method: "connection.gateway.create",
      receipt,
    } as const;
    expect(gatewayCreateResult.parse(created)).toEqual(created);
    [
      { ...created, keyCustody: "lost" },
      { ...created, keyCustody: undefined },
      { ...created, connection: { ...gateway, revision: "2" } },
      { ...created, receipt: { ...receipt, method: "connection.create" } },
      {
        ...created,
        connection: {
          ...gateway,
          executor: "codex-cli",
          gateway: undefined,
        },
      },
      { ...created, apiKey: creation.apiKey },
    ].forEach((value) => {
      expect(gatewayCreateResult.safeParse(value).success).toBe(false);
    });
  });

  it("bounds the model list and refuses duplicate or unusable ids", () => {
    const listed = {
      connectionId: "connection_gw",
      format: "openai",
      method: "connection.models.list",
      models: [
        { id: "anthropic/claude-sonnet-4.5" },
        { displayName: "GPT-5", id: "openai/gpt-5" },
      ],
      omitted: 1,
      truncated: false,
    } as const;
    expect(modelsListResult.parse(listed)).toEqual(listed);
    const withEfforts = {
      ...listed,
      format: "executor",
      models: [
        {
          defaultEffort: "medium",
          displayName: "GPT-5.5",
          efforts: ["low", "medium", "high"],
          id: "gpt-5.5",
        },
      ],
    } as const;
    expect(modelsListResult.parse(withEfforts)).toEqual(withEfforts);
    expect(
      modelsListResult.parse({ ...listed, models: [{ efforts: [], id: "m" }] })
        .models,
    ).toEqual([{ efforts: [], id: "m" }]);
    // A vendor account's list comes from its CLI or from Maia's short list.
    expect(
      ["declared", "executor"].map(
        (format) => modelsListResult.safeParse({ ...listed, format }).success,
      ),
    ).toEqual([true, true]);
    [
      { ...listed, models: [listed.models[0], listed.models[0]] },
      { ...listed, models: [{ id: "bad model" }] },
      { ...listed, models: [{ displayName: "x\u001B[2J", id: "m" }] },
      { ...listed, models: [{ displayName: "x\u202Ey", id: "m" }] },
      { ...listed, models: [{ displayName: "x\u2028y", id: "m" }] },
      { ...listed, format: "gemini" },
      { ...listed, models: [{ defaultEffort: "low", efforts: [], id: "m" }] },
      { ...listed, models: [{ efforts: ["low", "low"], id: "m" }] },
      { ...listed, models: [{ efforts: ["Turbo mode"], id: "m" }] },
      { ...listed, models: [{ efforts: ["x".repeat(33)], id: "m" }] },
      { ...listed, models: [{ defaultEffort: "high", id: "m" }] },
      {
        ...listed,
        models: [{ defaultEffort: "high", efforts: ["low"], id: "m" }],
      },
      { ...listed, models: [{ id: "m", speed: "fast" }] },
      { ...listed, omitted: -1 },
      {
        ...listed,
        models: Array.from(
          { length: MAX_CONNECTION_MODELS + 1 },
          (_, index) => ({
            id: `model-${String(index)}`,
          }),
        ),
      },
    ].forEach((value) => {
      expect(modelsListResult.safeParse(value).success).toBe(false);
    });
  });
});

describe("gateway key by reference", () => {
  const { apiKey: _key, ...withoutKey } = creation;
  const referenced = {
    ...gateway,
    gateway: { ...gateway.gateway, keyEnv: "MAIA_GATEWAY_API_KEY" },
  };

  it("takes the name of the Node variable that holds the key instead of the key", () => {
    [
      "MAIA_GATEWAY_API_KEY",
      "MAIA_GATEWAY_API_KEY_TEAM_B",
      "MAIA_GATEWAY_API_KEY_2",
    ].forEach((apiKeyEnvironment) => {
      expect(
        gatewayCreate.parse({ ...withoutKey, apiKeyEnv: apiKeyEnvironment }),
      ).toEqual({
        ...withoutKey,
        apiKeyEnv: apiKeyEnvironment,
      });
    });
  });

  it("names no variable but the ones Maia reserves for gateway keys", () => {
    [
      "PATH",
      "AWS_SECRET_ACCESS_KEY",
      "MAIA_NODE_TOKEN",
      "MAIA_GATEWAY_API_KEY_",
      "MAIA_GATEWAY_API_KEY__B",
      "MAIA_GATEWAY_API_KEYS",
      "MAIA_GATEWAY_API_KEY_b",
      "MAIA_GATEWAY_API_KEY\n",
      `MAIA_GATEWAY_API_KEY_${"A".repeat(44)}`,
      "maia_gateway_api_key",
      "",
    ].forEach((apiKeyEnvironment) => {
      expect(
        gatewayCreate.safeParse({ ...withoutKey, apiKeyEnv: apiKeyEnvironment })
          .success,
      ).toBe(false);
    });
  });

  it("takes exactly one of the key and its reference", () => {
    expect(
      gatewayCreate.safeParse({
        ...creation,
        apiKeyEnv: "MAIA_GATEWAY_API_KEY",
      }).success,
    ).toBe(false);
    expect(gatewayCreate.safeParse(withoutKey).success).toBe(false);
  });

  it("keeps only the variable name on the record and reports the key as referenced", () => {
    expect(connectionSchema.parse(referenced)).toEqual(referenced);
    expect(
      connectionSchema.safeParse({
        ...gateway,
        gateway: { ...gateway.gateway, keyEnv: "PATH" },
      }).success,
    ).toBe(false);
    const created = {
      commandId: "command_gw",
      connection: referenced,
      delivery: "new",
      keyCustody: "referenced",
      method: "connection.gateway.create",
      receipt,
    } as const;
    expect(gatewayCreateResult.parse(created)).toEqual(created);
  });
});

describe("gateway Sessions", () => {
  const base = {
    commandId: "command_session",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;

  it("takes a gateway connection with an executor and an optional model", () => {
    const value = {
      ...base,
      connectionId: "connection_gw",
      executor: "codex-cli",
      model: "openai/gpt-5-codex",
    } as const;
    expect(sessionCreateParametersSchema.parse(value)).toEqual(value);
    expect(modelId.parse("claude-sonnet-4-5@20250929")).toBe(
      "claude-sonnet-4-5@20250929",
    );
  });

  it("refuses a model without a connection or a kind that takes one, and a definition beside an executor", () => {
    [
      { ...base, executor: "pi", model: "claude-sonnet-4-5" },
      { ...base, model: "claude-sonnet-4-5" },
      {
        ...base,
        connectionId: "connection_gw",
        definitionRef: {
          contentDigest: `sha256:${"a".repeat(64)}`,
          key: "coder",
          version: "1",
        },
      },
      {
        ...base,
        connectionId: "connection_gw",
        executor: "claude-code",
        model: 'x"; rm -rf /',
      },
    ].forEach((value) => {
      expect(sessionCreateParametersSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });
});
