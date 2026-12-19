import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const nil = JSON.parse("null") as null;
const at = "2026-09-29T20:00:00.000Z";
const connection = {
  configRoot: {
    kind: "maia-managed",
    path: "/Users/example/.maia/accounts/connection_01",
  },
  connectionId: "connection_01",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 4,
  name: "codex-acme",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
} as const;
const receipt = (commandId: string, method: string, revision: string) => ({
  actorId: "actor_01",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: connection.connectionId, type: "connection" },
  updatedAt: at,
});
const createInput = {
  commandId: "command_01",
  configRootKind: "maia-managed",
  executor: "codex-cli",
  maxConcurrentSessions: 4,
  name: "codex-acme",
} as const;
const creation = {
  commandId: createInput.commandId,
  connection,
  delivery: "new",
  method: "connection.create",
  receipt: receipt(createInput.commandId, "connection.create", "1"),
};
const stateInput = {
  commandId: "command_02",
  connectionId: connection.connectionId,
  expectedRevision: "1",
  state: "disabled",
} as const;
const stateChange = {
  commandId: stateInput.commandId,
  connection: { ...connection, revision: "2", state: "disabled" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.state.set",
  receipt: receipt(stateInput.commandId, "connection.state.set", "2"),
};
const capacityInput = {
  commandId: "command_03",
  connectionId: connection.connectionId,
  expectedRevision: "1",
  maxConcurrentSessions: 16,
} as const;
const capacityChange = {
  commandId: capacityInput.commandId,
  connection: { ...connection, maxConcurrentSessions: 16, revision: "2" },
  delivery: "new",
  expectedRevision: "1",
  method: "connection.capacity.set",
  receipt: receipt(capacityInput.commandId, "connection.capacity.set", "2"),
};
const snapshot = {
  account: { email: "dev@example.com", plan: "max" },
  checkedAt: at,
  windows: [
    { id: "five_hour", kind: "session", resetsAt: at, usedPercent: 40 },
    { id: "seven_day", kind: "weekly", usedPercent: 10 },
  ],
} as const;
const usageShown = {
  connection: { ...connection, usage: snapshot },
  method: "connection.usage.show",
};
const loginInput = {
  commandId: "command_04",
  connectionId: connection.connectionId,
  expectedRevision: "1",
  flow: "device-code",
} as const;
const loginStarted = {
  commandId: loginInput.commandId,
  connection: { ...connection, revision: "2" },
  delivery: "new",
  expectedRevision: "1",
  login: {
    expiresAt: at,
    loginId: "login_01",
    userCode: "ABCD-EFGH",
    verificationUrl: "https://auth.openai.com/codex/device",
  },
  method: "connection.login.start",
  receipt: receipt(loginInput.commandId, "connection.login.start", "2"),
};
const claude = { ...connection, executor: "claude-code" } as const;
const pastedInput = {
  ...loginInput,
  commandId: "command_05",
  flow: "pasted-code",
} as const;
const pastedStarted = {
  ...loginStarted,
  commandId: pastedInput.commandId,
  connection: { ...claude, revision: "2" },
  login: {
    authUrl: "https://claude.com/cai/oauth/authorize?code=true",
    expiresAt: at,
    loginId: "login_02",
  },
  receipt: receipt(pastedInput.commandId, "connection.login.start", "2"),
};
const completeInput = {
  authorizationCode: "one-time-code",
  commandId: "command_06",
  connectionId: connection.connectionId,
  expectedRevision: "2",
  loginId: "login_02",
} as const;
const loginCompleted = {
  commandId: completeInput.commandId,
  connection: { ...claude, revision: "3" },
  delivery: "new",
  expectedRevision: "2",
  method: "connection.login.complete",
  receipt: receipt(completeInput.commandId, "connection.login.complete", "3"),
};
const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };

void test("connection SDK maps usage and sign-in operations", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(usageShown, seen).showConnectionUsage(
      { connectionId: connection.connectionId, refresh: true },
      options,
    ),
    usageShown,
  );
  assert.deepEqual(
    await clientFor(loginStarted, seen).startConnectionLogin(
      loginInput,
      options,
    ),
    loginStarted,
  );
  assert.deepEqual(seen, [
    {
      method: "connection.usage.show",
      parameters: { connectionId: connection.connectionId, refresh: true },
    },
    { method: "connection.login.start", parameters: loginInput },
  ]);
  await assert.rejects(
    clientFor({
      ...loginStarted,
      login: {
        authUrl: "https://auth.openai.com/x",
        expiresAt: at,
        loginId: "l",
      },
    }).startConnectionLogin(loginInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...usageShown,
      connection: { ...usageShown.connection, connectionId: "connection_x" },
    }).showConnectionUsage({ connectionId: connection.connectionId }, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("connection SDK starts a pasted-code sign-in and finishes it with the code", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(pastedStarted, seen).startConnectionLogin(
      pastedInput,
      options,
    ),
    pastedStarted,
  );
  assert.deepEqual(
    await clientFor(loginCompleted, seen).completeConnectionLogin(
      completeInput,
      options,
    ),
    loginCompleted,
  );
  assert.deepEqual(seen, [
    { method: "connection.login.start", parameters: pastedInput },
    { method: "connection.login.complete", parameters: completeInput },
  ]);
  const { login: _login, ...withoutLink } = pastedStarted;
  await assert.rejects(
    clientFor({
      ...withoutLink,
      login: { ...loginStarted.login, loginId: "login_02" },
    }).startConnectionLogin(pastedInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...loginCompleted,
      expectedRevision: "1",
    }).completeConnectionLogin(completeInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});

void test("connection SDK maps five operations losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(creation, seen).createConnection(createInput, options),
    creation,
  );
  assert.deepEqual(
    await clientFor(
      { items: [connection], method: "connection.list" },
      seen,
    ).listConnections({ limit: 8 }, options),
    { items: [connection], method: "connection.list" },
  );
  assert.deepEqual(
    await clientFor(
      { connection, method: "connection.show" },
      seen,
    ).showConnection({ connectionId: connection.connectionId }, options),
    { connection, method: "connection.show" },
  );
  assert.deepEqual(
    await clientFor(stateChange, seen).setConnectionState(stateInput, options),
    stateChange,
  );
  assert.deepEqual(
    await clientFor(capacityChange, seen).setConnectionCapacity(
      capacityInput,
      options,
    ),
    capacityChange,
  );
  assert.deepEqual(seen, [
    { method: "connection.create", parameters: createInput },
    { method: "connection.list", parameters: { limit: 8 } },
    {
      method: "connection.show",
      parameters: { connectionId: connection.connectionId },
    },
    { method: "connection.state.set", parameters: stateInput },
    { method: "connection.capacity.set", parameters: capacityInput },
  ]);
});

void test("connection SDK rejects mismatched echoes", async () => {
  await assert.rejects(
    clientFor({ connection, method: "connection.show" }).showConnection(
      { connectionId: "connection_other" },
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...creation,
      connection: { ...connection, name: "other" },
    }).createConnection(createInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...stateChange,
      connection: { ...stateChange.connection, state: "enabled" },
    }).setConnectionState(stateInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...capacityChange,
      connection: { ...capacityChange.connection, maxConcurrentSessions: 8 },
    }).setConnectionCapacity(capacityInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});

const gatewayInput = {
  apiKey: "vck_test_0123456789",
  baseUrl: "https://ai-gateway.vercel.sh",
  commandId: "command_05",
  name: "vercel",
} as const;
const gatewayRecord = {
  ...connection,
  connectionId: "connection_gw",
  executor: "gateway",
  gateway: { baseUrl: gatewayInput.baseUrl },
  name: gatewayInput.name,
} as const;
const gatewayCreated = {
  commandId: gatewayInput.commandId,
  connection: gatewayRecord,
  delivery: "new",
  keyCustody: "stored",
  method: "connection.gateway.create",
  receipt: {
    ...receipt(gatewayInput.commandId, "connection.gateway.create", "1"),
    target: { id: gatewayRecord.connectionId, type: "connection" },
  },
};
const modelsListed = {
  connectionId: gatewayRecord.connectionId,
  format: "anthropic",
  method: "connection.models.list",
  models: [{ displayName: "Claude Sonnet 4.5", id: "claude-sonnet-4-5" }],
  omitted: 0,
  truncated: false,
} as const;

void test("connection SDK maps gateway creation and model listing", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(gatewayCreated, seen).createGatewayConnection(
      gatewayInput,
      options,
    ),
    gatewayCreated,
  );
  assert.deepEqual(
    await clientFor(modelsListed, seen).listConnectionModels(
      { connectionId: gatewayRecord.connectionId },
      options,
    ),
    modelsListed,
  );
  assert.deepEqual(seen, [
    { method: "connection.gateway.create", parameters: gatewayInput },
    {
      method: "connection.models.list",
      parameters: { connectionId: gatewayRecord.connectionId },
    },
  ]);
});

void test("connection SDK refuses a gateway echo that differs or carries the key", async () => {
  await assert.rejects(
    clientFor({
      ...gatewayCreated,
      connection: {
        ...gatewayRecord,
        gateway: { baseUrl: "https://other.example.com" },
      },
    }).createGatewayConnection(gatewayInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...gatewayCreated,
      connection: {
        ...gatewayRecord,
        gateway: { ...gatewayRecord.gateway, apiKey: gatewayInput.apiKey },
      },
    }).createGatewayConnection(gatewayInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...modelsListed,
      connectionId: "connection_x",
    }).listConnectionModels(
      { connectionId: gatewayRecord.connectionId },
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

const digest = `sha256:${"b".repeat(64)}`;
const detected = {
  executors: [
    {
      auth: "unknown",
      binary: { found: false },
      executableApproved: false,
      executor: "claude-code",
    },
    {
      accountKind: "chatgpt",
      auth: "vendor-login",
      binary: {
        found: true,
        onNodePath: true,
        path: "/Users/example/.local/bin/codex",
        version: "0.160.0",
      },
      executableApproved: true,
      executor: "codex-cli",
    },
  ],
  method: "connection.detect",
} as const;
const setupPreview = {
  actorId: "actor_01",
  commandId: "command_setup",
  expiresAt: "2026-09-29T20:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  items: [
    { auth: "unknown", executor: "claude-code", reason: "missing" },
    {
      auth: "vendor-login",
      connection: { action: "create", maxConcurrentSessions: 2, name: "codex" },
      executable: {
        action: "existing",
        path: "/Users/example/.local/bin/codex",
      },
      executor: "codex-cli",
    },
  ],
  method: "connection.system.preview",
  proof: "p".repeat(43),
} as const;
const setupConfirmed = {
  actorId: "actor_01",
  commandId: "command_setup",
  delivery: "new",
  inputDigest: digest,
  items: [],
  method: "connection.system.confirm",
} as const;

void test("connection SDK maps detect and system setup and checks their echoes", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(detected, seen).detectConnections({}, options),
    detected,
  );
  assert.deepEqual(
    await clientFor(detected, seen).detectConnections(
      { upkeep: true },
      options,
    ),
    detected,
  );
  assert.deepEqual(
    await clientFor(setupPreview, seen).previewSystemConnections(
      { commandId: "command_setup" },
      options,
    ),
    setupPreview,
  );
  const confirmation = {
    commandId: "command_setup",
    inputDigest: digest,
    proof: setupPreview.proof,
  };
  assert.deepEqual(
    await clientFor(setupConfirmed, seen).confirmSystemConnections(
      confirmation,
      options,
    ),
    setupConfirmed,
  );
  assert.deepEqual(seen, [
    { method: "connection.detect", parameters: {} },
    { method: "connection.detect", parameters: { upkeep: true } },
    {
      method: "connection.system.preview",
      parameters: { commandId: "command_setup" },
    },
    { method: "connection.system.confirm", parameters: confirmation },
  ]);
  await assert.rejects(
    clientFor(setupPreview).previewSystemConnections(
      { commandId: "command_other" },
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...setupConfirmed,
      inputDigest: `sha256:${"c".repeat(64)}`,
    }).confirmSystemConnections(confirmation, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});

void test("connection SDK asks for pi and refuses a confirmation that drops it", async () => {
  const pi = {
    binary: { found: true, onNodePath: true, path: "/usr/local/bin/pi" },
    executableApproved: false,
    executor: "pi",
  } as const;
  const seen: unknown[] = [];
  const withPi = { ...detected, integrations: [pi] };
  assert.deepEqual(
    await clientFor(withPi, seen).detectConnections(
      { includeIntegrations: true },
      options,
    ),
    withPi,
  );
  const preview = {
    ...setupPreview,
    includeIntegrations: true,
    integrations: [
      {
        executable: { action: "approve", path: pi.binary.path },
        executor: "pi",
      },
    ],
  } as const;
  const asked = { commandId: "command_setup", includeIntegrations: true };
  assert.deepEqual(
    await clientFor(preview, seen).previewSystemConnections(asked, options),
    preview,
  );
  const confirmation = {
    ...asked,
    inputDigest: digest,
    proof: setupPreview.proof,
  };
  const confirmed = {
    ...setupConfirmed,
    integrations: [{ executor: "pi" }],
  } as const;
  assert.deepEqual(
    await clientFor(confirmed, seen).confirmSystemConnections(
      confirmation,
      options,
    ),
    confirmed,
  );
  assert.deepEqual(seen, [
    { method: "connection.detect", parameters: { includeIntegrations: true } },
    { method: "connection.system.preview", parameters: asked },
    { method: "connection.system.confirm", parameters: confirmation },
  ]);
  await assert.rejects(
    clientFor(setupConfirmed).confirmSystemConnections(confirmation, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});

const upkeepInput = {
  commandId: "command_upkeep",
  executor: "claude-code",
  policy: "off",
} as const;
const upkeepPreview = {
  actorId: "actor_01",
  authorizationRevision: 3,
  commandId: upkeepInput.commandId,
  current: "notify",
  executor: upkeepInput.executor,
  expiresAt: "2026-09-29T20:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "connection.upkeep.preview",
  policy: upkeepInput.policy,
  policyRevision: 0,
  proof: "a".repeat(43),
} as const;
const upkeepConfirmed = {
  actorId: "actor_01",
  commandId: upkeepInput.commandId,
  delivery: "new",
  executor: upkeepInput.executor,
  inputDigest: digest,
  method: "connection.upkeep.confirm",
  policy: upkeepInput.policy,
  policyRevision: 1,
  receipt: {
    ...receipt(upkeepInput.commandId, "connection.upkeep.confirm", "2"),
    target: { id: "claude-code", type: "integration-authorization" },
  },
} as const;

void test("connection SDK maps upkeep refresh, preview and confirm and checks their echoes", async () => {
  const seen: unknown[] = [];
  const refreshed = {
    executors: [
      { executor: "claude-code", refreshed: false },
      { executor: "codex-cli", refreshed: false },
    ],
    method: "connection.upkeep.refresh",
  };
  assert.deepEqual(
    await clientFor(refreshed, seen).refreshConnectionUpkeep({}, options),
    refreshed,
  );
  assert.deepEqual(
    await clientFor(upkeepPreview, seen).previewConnectionUpkeep(
      upkeepInput,
      options,
    ),
    upkeepPreview,
  );
  const confirmation = {
    ...upkeepInput,
    inputDigest: digest,
    proof: upkeepPreview.proof,
  };
  assert.deepEqual(
    await clientFor(upkeepConfirmed, seen).confirmConnectionUpkeep(
      confirmation,
      options,
    ),
    upkeepConfirmed,
  );
  assert.deepEqual(seen, [
    { method: "connection.upkeep.refresh", parameters: {} },
    { method: "connection.upkeep.preview", parameters: upkeepInput },
    { method: "connection.upkeep.confirm", parameters: confirmation },
  ]);
  await assert.rejects(
    clientFor({
      ...upkeepPreview,
      executor: "codex-cli",
    }).previewConnectionUpkeep(upkeepInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({ ...upkeepConfirmed, policy: "notify" }).confirmConnectionUpkeep(
      confirmation,
      options,
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});

const harnessInput = {
  commandId: "command_install",
  executor: "codex-cli",
} as const;
const harnessPreview = {
  actorId: "actor_01",
  ...harnessInput,
  expiresAt: "2026-09-29T20:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "harness.install.preview",
  plan: {
    command:
      "npm install --global --prefix /Users/example/.local @openai/codex@0.160.0",
    package: "@openai/codex",
    prefix: "/Users/example/.local",
    publishedAt: "2026-09-20T10:00:00.000Z",
    version: "0.160.0",
  },
  proof: "a".repeat(43),
  state: "ready",
} as const;
const harnessConfirmation = {
  ...harnessInput,
  inputDigest: digest,
  proof: harnessPreview.proof,
};
const harnessInstalled = {
  actorId: "actor_01",
  approval: {
    ...receipt("command_install-approve", "integration.apply.codex", "1"),
    target: { id: "codex", type: "integration-authorization" },
  },
  ...harnessInput,
  delivery: "new",
  inputDigest: digest,
  installed: { binary: "/Users/example/.local/bin/codex", version: "0.160.0" },
  method: "harness.install.confirm",
  receipt: {
    ...receipt(harnessInput.commandId, "harness.install.confirm", "1"),
    target: { id: "codex-cli", type: "harness" },
  },
} as const;

void test("connection SDK maps CLI install preview and confirm and checks their echoes", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(harnessPreview, seen).previewHarnessInstall(
      harnessInput,
      options,
    ),
    harnessPreview,
  );
  assert.deepEqual(
    await clientFor(harnessInstalled, seen).confirmHarnessInstall(
      harnessConfirmation,
      options,
    ),
    harnessInstalled,
  );
  assert.deepEqual(seen, [
    { method: "harness.install.preview", parameters: harnessInput },
    { method: "harness.install.confirm", parameters: harnessConfirmation },
  ]);
  await assert.rejects(
    clientFor({
      ...harnessPreview,
      executor: "claude-code",
    }).previewHarnessInstall(harnessInput, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...harnessInstalled,
      inputDigest: `sha256:${"c".repeat(64)}`,
    }).confirmHarnessInstall(harnessConfirmation, options),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
});
