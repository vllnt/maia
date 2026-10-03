import { describe, expect, it } from "vitest";

import { coordinatorToolDefinitions } from "../coordinator-tool/index.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  connectionDetectResultSchema as detectResult,
  connectionSystemConfirmParametersSchema as confirmParameters,
  connectionSystemConfirmResultSchema as confirmResult,
  connectionSystemPreviewParametersSchema as previewParameters,
  connectionSystemPreviewResultSchema as previewResult,
} from "./contract.js";

const nil: null = JSON.parse("null");
const claude = {
  accountKind: "api_key_helper",
  auth: "custom-endpoint",
  binary: {
    found: true,
    onNodePath: true,
    path: "/Users/example/.local/bin/claude",
    version: "2.1.287",
  },
  endpoint: { credential: "helper", host: "proxy.example.host26" },
  executableApproved: false,
  executor: "claude-code",
} as const;
const codex = {
  accountKind: "chatgpt",
  auth: "vendor-login",
  binary: {
    found: true,
    onNodePath: true,
    path: "/Users/example/.local/bin/codex",
    version: "0.160.0",
  },
  connection: {
    connectionId: "connection_codex",
    name: "codex",
    state: "enabled",
  },
  executableApproved: true,
  executor: "codex-cli",
} as const;
const proof = "a".repeat(43);
const inputDigest = `sha256:${"b".repeat(64)}`;
const codexRecord = {
  configRoot: { kind: "system-default" },
  connectionId: "connection_codex",
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 6,
  name: "codex",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-02T10:00:00.000Z",
} as const;
const receipt = (method: string, target: { id: string; type: string }) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_setup_codex",
  createdAt: "2026-10-02T10:00:00.000Z",
  eventCursor: "9",
  method,
  receiptId: "receipt_setup",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: "2026-10-02T10:00:00.000Z",
});

const parseCodex = (item: unknown) =>
  detectResult.parse({
    executors: [claude, item],
    method: "connection.detect",
  });

const parseClaude = (item: unknown) =>
  detectResult.parse({
    executors: [item, codex],
    method: "connection.detect",
  });

describe("connection.detect", () => {
  it("reports both executors in order with no account identity", () => {
    const value = { executors: [claude, codex], method: "connection.detect" };
    expect(detectResult.parse(value)).toEqual(value);
    expect(localNodeSuccessResultSchema.parse(value)).toEqual(value);
    expect(() =>
      detectResult.parse({ ...value, executors: [codex, claude] }),
    ).toThrow();
    expect(() =>
      detectResult.parse({
        ...value,
        executors: [{ ...claude, email: "person@example.com" }, codex],
      }),
    ).toThrow();
  });

  it("carries a worker prompt check for an installed Codex alone", () => {
    expect(
      ["ok", "failed", "inconclusive"].map(
        (workerPrompt) =>
          parseCodex({ ...codex, workerPrompt }).executors[1].workerPrompt,
      ),
    ).toEqual(["ok", "failed", "inconclusive"]);
    expect(() => parseCodex({ ...codex, workerPrompt: "passed" })).toThrow();
    expect(() => parseClaude({ ...claude, workerPrompt: "ok" })).toThrow();
    expect(() =>
      parseCodex({
        auth: "unknown",
        binary: { found: false },
        executableApproved: false,
        executor: "codex-cli",
        workerPrompt: "ok",
      }),
    ).toThrow();
  });

  it("names an endpoint host only for a custom endpoint, never a URL", () => {
    expect(() => parseClaude({ ...claude, endpoint: undefined })).toThrow();
    expect(() =>
      parseClaude({
        ...codex,
        endpoint: claude.endpoint,
        executor: "claude-code",
      }),
    ).toThrow();
    expect(() =>
      parseClaude({
        ...claude,
        endpoint: { credential: "helper", host: "https://h/v1" },
      }),
    ).toThrow();
    expect(
      parseClaude({
        auth: "unknown",
        binary: { found: false },
        executableApproved: false,
        executor: "claude-code",
      }),
    ).toBeDefined();
  });

  it("preserves a bounded optional gateway hint in detect JSON", () => {
    const hint =
      "maia login gateway --name <name> --base-url https://proxy.example.host26 --api-key-stdin";
    const item = { ...claude, endpoint: { ...claude.endpoint, hint } };
    const result = parseClaude(item);
    expect(detectResult.parse(JSON.parse(JSON.stringify(result)))).toEqual(
      result,
    );
    expect(result.executors[0].endpoint?.hint).toBe(hint);
    ["", "x".repeat(2301), "line\nbreak", "escape\u001B"].forEach((invalid) => {
      expect(() =>
        parseClaude({ ...item, endpoint: { ...item.endpoint, hint: invalid } }),
      ).toThrow();
    });
  });

  it("is a read the coordinator may call; setup is for a person", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "connection.detect",
        parameters: {},
      }),
    ).toEqual({ method: "connection.detect", parameters: {} });
    expect(() =>
      localNodeRequestPayloadSchema.parse({
        method: "connection.detect",
        parameters: { path: "/tmp" },
      }),
    ).toThrow();
    const tools = coordinatorToolDefinitions().map((tool) => tool.operation);
    expect(tools).toContain("connection.detect");
    expect(tools).not.toContain("connection.system.preview");
    expect(tools).not.toContain("connection.system.confirm");
    expect(LOCAL_NODE_METHOD_EXPOSURE["connection.system.confirm"]).toBe(
      "human-only",
    );
    expect(LOCAL_NODE_METHOD_EXPOSURE["connection.system.preview"]).toBe(
      "human-only",
    );
  });
});

describe("connection.system preview and confirm", () => {
  const items = [
    {
      auth: "custom-endpoint",
      endpoint: claude.endpoint,
      executor: "claude-code",
      reason: "settings-endpoint",
    },
    {
      auth: "vendor-login",
      connection: { action: "create", maxConcurrentSessions: 6, name: "codex" },
      executable: {
        action: "approve",
        path: codex.binary.path,
        version: "0.160.0",
      },
      executor: "codex-cli",
    },
  ] as const;
  const preview = {
    actorId: "actor_local_user",
    commandId: "command_setup",
    expiresAt: "2026-10-02T10:01:00.000Z",
    inputDigest,
    issuedAt: "2026-10-02T10:00:00.000Z",
    items,
    method: "connection.system.preview",
    proof,
  } as const;

  it("binds a plan to a proof, digest and expiry", () => {
    expect(
      previewParameters.parse({
        commandId: "command_setup",
        maxConcurrentSessions: 6,
      }),
    ).toBeDefined();
    expect(() =>
      previewParameters.parse({
        commandId: "command_setup",
        maxConcurrentSessions: 17,
      }),
    ).toThrow();
    expect(previewResult.parse(preview)).toEqual(preview);
    expect(() =>
      previewResult.parse({ ...preview, expiresAt: preview.issuedAt }),
    ).toThrow();
    expect(() =>
      previewResult.parse({
        ...preview,
        items: [items[0], { ...items[1], reason: "missing" }],
      }),
    ).toThrow();
    expect(() =>
      confirmParameters.parse({ commandId: "command_setup", inputDigest }),
    ).toThrow();
    expect(
      confirmParameters.parse({
        commandId: "command_setup",
        inputDigest,
        proof,
      }),
    ).toBeDefined();
  });

  it("carries each Connection's slot cap and the cap a confirmation repeats", () => {
    const existing = {
      ...items[1],
      connection: {
        action: "existing",
        connectionId: "connection_codex",
        maxConcurrentSessions: 4,
        name: "codex",
      },
    } as const;
    const value = {
      ...preview,
      items: [items[0], existing],
      maxConcurrentSessions: 6,
    };
    expect(previewResult.parse(value)).toEqual(value);
    expect(
      confirmParameters.parse({
        commandId: value.commandId,
        inputDigest,
        maxConcurrentSessions: value.maxConcurrentSessions,
        proof,
      }),
    ).toBeDefined();
    expect(() =>
      previewResult.parse({ ...value, maxConcurrentSessions: 17 }),
    ).toThrow();
    const { maxConcurrentSessions: _cap, ...uncapped } = existing.connection;
    expect(() =>
      previewResult.parse({
        ...value,
        items: [items[0], { ...existing, connection: uncapped }],
      }),
    ).toThrow();
  });

  it("returns each used Connection with the receipts this command caused", () => {
    const value = {
      actorId: "actor_local_user",
      commandId: "command_setup",
      delivery: "new",
      inputDigest,
      items: [
        {
          approvalReceipt: receipt("integration.apply.codex", {
            id: "codex",
            type: "integration_authorization",
          }),
          connection: codexRecord,
          connectionReceipt: receipt("connection.create", {
            id: "connection_codex",
            type: "connection",
          }),
          executor: "codex-cli",
        },
      ],
      method: "connection.system.confirm",
    };
    expect(confirmResult.parse(value)).toEqual(value);
    expect(() =>
      confirmResult.parse({
        ...value,
        items: [
          {
            ...value.items[0],
            connection: {
              ...codexRecord,
              configRoot: { kind: "maia-managed", path: "/tmp/a" },
            },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      confirmResult.parse({
        ...value,
        items: [
          {
            ...value.items[0],
            connectionReceipt: receipt("connection.create", {
              id: "connection_other",
              type: "connection",
            }),
          },
        ],
      }),
    ).toThrow();
  });
});
