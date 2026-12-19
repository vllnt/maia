import { describe, expect, it } from "vitest";

import { coordinatorToolDefinitions } from "../coordinator-tool/index.js";
import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  connectionDetectResultSchema as detectResult,
  connectionSystemConfirmParametersSchema as confirmParameters,
  connectionSystemConfirmResultSchema as confirmResult,
  connectionSystemPreviewParametersSchema as previewParameters,
  connectionSystemPreviewResultSchema as previewResult,
  connectionUpkeepConfirmParametersSchema as upkeepConfirmParameters,
  connectionUpkeepConfirmResultSchema as upkeepConfirmResult,
  connectionUpkeepPreviewParametersSchema as upkeepPreviewParameters,
  connectionUpkeepPreviewResultSchema as upkeepPreviewResult,
  connectionUpkeepRefreshResultSchema as refreshResult,
} from "./contract.js";
import { CONNECTION_FEATURE_OPERATIONS } from "./feature.js";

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
  endpoint: { credential: "helper", host: "proxy.example.test" },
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
      "maia login gateway --name <name> --base-url https://proxy.example.test --api-key-stdin";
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

  it("lets a client ask for the upkeep facts and for nothing else", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "connection.detect",
        parameters: { upkeep: true },
      }),
    ).toEqual({ method: "connection.detect", parameters: { upkeep: true } });
    expect(() =>
      localNodeRequestPayloadSchema.parse({
        method: "connection.detect",
        parameters: { upkeep: "yes" },
      }),
    ).toThrow();
  });

  it("lets a client ask for the maia a Session runs, and carries its state", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "connection.detect",
        parameters: { sessionCli: true },
      }),
    ).toEqual({
      method: "connection.detect",
      parameters: { sessionCli: true },
    });
    const executors = [
      {
        auth: "unknown",
        binary: { found: false },
        executableApproved: false,
        executor: "claude-code",
      },
      {
        auth: "unknown",
        binary: { found: false },
        executableApproved: false,
        executor: "codex-cli",
      },
    ];
    const parse = (sessionCli: unknown) =>
      detectResult.parse({
        executors,
        method: "connection.detect",
        sessionCli,
      });
    expect(
      parse({ path: "/usr/local/bin/maia", state: "broken" }).sessionCli,
    ).toEqual({
      path: "/usr/local/bin/maia",
      state: "broken",
    });
    expect(parse({ state: "missing" }).sessionCli).toEqual({
      state: "missing",
    });
    const mismatched = {
      nodeVersion: "0.1.0",
      path: "/usr/local/bin/maia",
      state: "mismatched",
      version: "0.0.9",
    };
    expect(parse(mismatched).sessionCli).toEqual(mismatched);
    const { version: _version, ...unnamed } = mismatched;
    expect(parse(unnamed).sessionCli).toEqual(unnamed);
    expect(() => parse({ ...mismatched, version: "hello world" })).toThrow();
    expect(() => parse({ ...mismatched, nodeVersion: undefined })).toThrow();
    expect(() => parse({ state: "fine" })).toThrow();
    expect(() => parse({ path: "/x/maia", state: "missing" })).toThrow();
    expect(() => parse({ state: "ok" })).toThrow();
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
    expect(agentExposureOf("connection.system.confirm").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("connection.system.preview").access).toBe(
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

  const withPi = (item: object) =>
    previewResult.parse({
      ...preview,
      includeIntegrations: true,
      integrations: [{ executor: "pi", ...item }],
    });

  it("plans pi's approval alone, never an account, when a client asks", () => {
    const asked = { commandId: "command_setup", includeIntegrations: true };
    expect(previewParameters.parse(asked)).toEqual(asked);
    const pi = { executable: { action: "approve", path: "/usr/local/bin/pi" } };
    expect(withPi(pi).integrations).toEqual([{ executor: "pi", ...pi }]);
    expect(withPi({ reason: "missing" }).integrations).toEqual([
      { executor: "pi", reason: "missing" },
    ]);
    expect(() => withPi({})).toThrow();
    expect(() => withPi({ ...pi, reason: "missing" })).toThrow();
    expect(() => withPi({ reason: "signed-out" })).toThrow();
    expect(() => withPi({ ...pi, executor: "codex-cli" })).toThrow();
    expect(() =>
      previewResult.parse({
        ...preview,
        integrations: [{ executor: "pi", ...pi }],
      }),
    ).toThrow();
    expect(() =>
      previewResult.parse({ ...preview, includeIntegrations: true }),
    ).toThrow();
    expect(
      detectResult.parse({
        executors: [claude, codex],
        integrations: [
          {
            binary: { found: false },
            executableApproved: false,
            executor: "pi",
          },
        ],
        method: "connection.detect",
      }).integrations,
    ).toEqual([
      { binary: { found: false }, executableApproved: false, executor: "pi" },
    ]);
    expect(
      confirmResult.parse({
        actorId: "actor_local_user",
        commandId: "command_setup",
        delivery: "new",
        inputDigest,
        integrations: [{ executor: "pi" }],
        items: [],
        method: "connection.system.confirm",
      }).integrations,
    ).toEqual([{ executor: "pi" }]);
  });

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
        maxConcurrentSessions: 65,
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
      previewResult.parse({ ...value, maxConcurrentSessions: 65 }),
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

const available = {
  checkedAt: "2026-10-23T10:00:00.000Z",
  source: "npm-registry",
  version: "2.1.310",
} as const;
const upkeepClaude = {
  auth: "vendor-login",
  binary: {
    found: true,
    onNodePath: true,
    path: "/Users/example/.local/bin/claude",
    version: "2.1.309",
  },
  executableApproved: false,
  executor: "claude-code",
  upkeep: {
    approved: { launchable: "yes", version: "2.1.287" },
    available,
    policy: "notify",
    proposal: {
      command: "maia integration plan claude-code",
      kind: "approve-installed",
    },
  },
} as const;
const upkeepCodex = {
  auth: "none",
  binary: { found: false },
  executableApproved: false,
  executor: "codex-cli",
} as const;
const detectedWith = (first: unknown) => ({
  executors: [first, upkeepCodex],
  method: "connection.detect",
});
const parseUpkeep = (upkeep: unknown) =>
  detectResult.parse(detectedWith({ ...upkeepClaude, upkeep }));

describe("connection.detect upkeep facts", () => {
  it("reports approval, availability and policy apart, each optional", () => {
    expect(detectResult.parse(detectedWith(upkeepClaude))).toEqual(
      detectedWith(upkeepClaude),
    );
    expect(
      detectResult.parse(
        detectedWith({ ...upkeepClaude, upkeep: { policy: "notify" } }),
      ),
    ).toBeDefined();
    expect(
      detectResult.parse(
        detectedWith({
          ...upkeepClaude,
          upkeep: { approved: { launchable: "unknown" }, policy: "off" },
        }),
      ),
    ).toBeDefined();
  });

  it("refuses an unknown launch state, a non-version and a proposal under off", () => {
    expect(() =>
      parseUpkeep({
        ...upkeepClaude.upkeep,
        approved: { launchable: "maybe" },
      }),
    ).toThrow();
    expect(() =>
      parseUpkeep({
        ...upkeepClaude.upkeep,
        approved: { launchable: "no" },
      }),
    ).toThrow();
    expect(() =>
      parseUpkeep({
        ...upkeepClaude.upkeep,
        available: { ...available, version: "latest" },
      }),
    ).toThrow();
    expect(() =>
      parseUpkeep({
        ...upkeepClaude.upkeep,
        available: { ...available, source: "https://example.test" },
      }),
    ).toThrow();
    expect(() =>
      parseUpkeep({ ...upkeepClaude.upkeep, policy: "off" }),
    ).toThrow();
    expect(
      parseUpkeep({ ...upkeepClaude.upkeep, policy: "auto" }),
    ).toBeDefined();
    expect(() =>
      parseUpkeep({ ...upkeepClaude.upkeep, policy: "always" }),
    ).toThrow();
  });
});

describe("connection.upkeep.refresh", () => {
  const value = {
    executors: [
      { available, executor: "claude-code", refreshed: true },
      { executor: "codex-cli", refreshed: false },
    ],
    method: "connection.upkeep.refresh",
  };

  it("returns both executors in order; an unreadable registry leaves one unknown", () => {
    expect(refreshResult.parse(value)).toEqual(value);
    expect(localNodeSuccessResultSchema.parse(value)).toEqual(value);
    expect(() =>
      refreshResult.parse({
        ...value,
        executors: [value.executors[1], value.executors[0]],
      }),
    ).toThrow();
  });

  it("says for each executor whether the registry answered just now", () => {
    expect(() =>
      refreshResult.parse({
        ...value,
        executors: [
          { available, executor: "claude-code" },
          { executor: "codex-cli" },
        ],
      }),
    ).toThrow();
  });

  it("takes no parameters", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "connection.upkeep.refresh",
        parameters: {},
      }),
    ).toBeDefined();
    expect(() =>
      localNodeRequestPayloadSchema.parse({
        method: "connection.upkeep.refresh",
        parameters: { registry: "https://example.test" },
      }),
    ).toThrow();
  });
});

describe("connection.upkeep preview and confirm", () => {
  const input = {
    commandId: "command_upkeep",
    executor: "claude-code",
    policy: "off",
  } as const;
  const upkeepPreview = {
    actorId: "actor_local_user",
    authorizationRevision: 3,
    commandId: input.commandId,
    current: "notify",
    executor: input.executor,
    expiresAt: "2026-10-23T10:01:00.000Z",
    inputDigest,
    issuedAt: "2026-10-23T10:00:00.000Z",
    method: "connection.upkeep.preview",
    policy: input.policy,
    policyRevision: 0,
    proof,
  } as const;

  it("sets only auto, notify or off, for the two executors", () => {
    expect(upkeepPreviewParameters.parse(input)).toEqual(input);
    expect(
      upkeepPreviewParameters.parse({ ...input, policy: "auto" }),
    ).toBeDefined();
    expect(
      upkeepConfirmParameters.parse({ ...input, inputDigest, proof }),
    ).toBeDefined();
    expect(() =>
      upkeepPreviewParameters.parse({ ...input, policy: "always" }),
    ).toThrow();
    expect(() =>
      upkeepPreviewParameters.parse({ ...input, executor: "pi" }),
    ).toThrow();
    expect(() =>
      upkeepConfirmParameters.parse({
        ...input,
        inputDigest: "sha256:x",
        proof,
      }),
    ).toThrow();
  });

  it("binds a preview to the authorization and policy revisions it read", () => {
    expect(upkeepPreviewResult.parse(upkeepPreview)).toEqual(upkeepPreview);
    expect(localNodeSuccessResultSchema.parse(upkeepPreview)).toEqual(
      upkeepPreview,
    );
    expect(() =>
      upkeepPreviewResult.parse({ ...upkeepPreview, authorizationRevision: 0 }),
    ).toThrow();
    expect(() =>
      upkeepPreviewResult.parse({ ...upkeepPreview, policyRevision: -1 }),
    ).toThrow();
    expect(() =>
      upkeepPreviewResult.parse({
        ...upkeepPreview,
        expiresAt: upkeepPreview.issuedAt,
      }),
    ).toThrow();
  });

  it("returns the policy it set with the receipt of that change", () => {
    const value = {
      actorId: "actor_local_user",
      commandId: input.commandId,
      delivery: "new",
      executor: input.executor,
      inputDigest,
      method: "connection.upkeep.confirm",
      policy: "off",
      policyRevision: 1,
      receipt: receipt("connection.upkeep.confirm", {
        id: "claude-code",
        type: "integration-authorization",
      }),
    } as const;
    expect(upkeepConfirmResult.parse(value)).toEqual(value);
    expect(localNodeSuccessResultSchema.parse(value)).toEqual(value);
    expect(() =>
      upkeepConfirmResult.parse({ ...value, delivery: "replayed" }),
    ).toThrow();
  });

  it("is a human operator operation, never a coordinator or model tool", () => {
    expect(agentExposureOf("connection.upkeep.preview").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("connection.upkeep.confirm").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("connection.upkeep.refresh").access).toBe(
      "unsupported",
    );
    const upkeep = CONNECTION_FEATURE_OPERATIONS.filter((operation) =>
      operation.method.startsWith("connection.upkeep."),
    );
    expect(upkeep.map((operation) => operation.method)).toEqual([
      "connection.upkeep.refresh",
      "connection.upkeep.preview",
      "connection.upkeep.confirm",
    ]);
    expect(
      upkeep.every((operation) => operation.projections.coordinator === false),
    ).toBe(true);
    expect(
      coordinatorToolDefinitions().some((tool) =>
        tool.operation.startsWith("connection.upkeep"),
      ),
    ).toBe(false);
    expect(
      upkeep.find((operation) => operation.method.endsWith(".confirm"))?.policy,
    ).toMatchObject({
      confirmation: "trusted-client-required",
      ownReceipt: true,
      receipt: "required",
      risk: "consequential",
    });
  });
});
