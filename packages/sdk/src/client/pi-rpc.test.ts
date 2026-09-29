import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "../index.js";

const digestFixture = (character: string): string => character.repeat(64);

const receiptFixture = (
  method: "integration.apply.pi-rpc" | "integration.remove.pi-rpc",
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: method.endsWith("apply.pi-rpc")
    ? "command_apply"
    : "command_remove",
  createdAt: "2026-08-17T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: method.endsWith("apply.pi-rpc")
    ? "receipt_apply"
    : "receipt_remove",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "authorization_pi_rpc_1", type: "integration-authorization" },
  updatedAt: "2026-08-17T12:00:00.000Z",
});

void test("preserves the request-scoped no-model Pi RPC probe result", async () => {
  let observedParameters: unknown;
  const client = createLocalNodeClient({
    request(envelope) {
      observedParameters = (
        envelope.payload as { readonly parameters: unknown }
      ).parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_pi_runtime_probe",
        payload: {
          ok: true,
          result: {
            adapter: "pi-rpc",
            authority: {
              modelTurn: false,
              ownerKind: "pi-rpc-probe",
              prompt: false,
              scope: "request",
              session: false,
              tools: false,
              workspace: false,
            },
            automaticCompactionEnabled: false,
            automaticRetryEnabled: false,
            executableVersion: "0.52.9",
            handshakeMilliseconds: 12,
            method: "runtime.probe",
            operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
            platform: { family: "unix", os: "macos" },
            releaseQualified: false,
            runtime: "pi",
            schemaVersion: 1,
            status: "ready",
            transport: "stdio-jsonl",
          },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const result = await client.probeRuntime(
    { runtime: "pi-rpc" },
    { messageId: "request_pi_runtime_probe" },
  );

  assert.deepEqual(observedParameters, { runtime: "pi-rpc" });
  assert.equal(result.adapter, "pi-rpc");
  if (result.adapter !== "pi-rpc") throw new Error("Expected Pi RPC result.");
  assert.deepEqual(result.authority, {
    modelTurn: false,
    ownerKind: "pi-rpc-probe",
    prompt: false,
    scope: "request",
    session: false,
    tools: false,
    workspace: false,
  });
});

void test("routes and validates all typed Pi RPC integration operations", async () => {
  const observed: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const authorizationIdentity = {
    adapterVersion: "pi-rpc-adapter-v1",
    conversationPolicyRevision: "pi-probe-v1",
    entryFileIdentity: {
      device: "16777234",
      inode: "223456789",
      sizeBytes: "65536",
    },
    entrySha256: digestFixture("b"),
    interpreterArchitecture: "arm64",
    interpreterFileIdentity: {
      device: "16777234",
      inode: "123456789",
      sizeBytes: "104857600",
    },
    interpreterSha256: digestFixture("c"),
    interpreterVersion: "24.19.0",
    ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
    packageClosureBytes: "1048576",
    packageClosureEntries: 128,
    packageClosureSha256: digestFixture("a"),
    packageManifestSha256: digestFixture("d"),
    packageName: "@mariozechner/pi-coding-agent",
    packageVersion: "0.52.9",
    planDigest: digestFixture("e"),
    planId: "plan_pi_rpc_01",
    revision: "1",
    vouchPolicyRevision: "vouch-v1",
  } as const;
  const authorization = { ...authorizationIdentity, state: "active" } as const;
  const results: ReadonlyMap<string, unknown> = new Map([
    [
      "integration.apply.pi-rpc",
      {
        authorization,
        delivery: "new",
        integration: "pi-rpc",
        method: "integration.apply.pi-rpc",
        outcome: "applied",
        receipt: receiptFixture("integration.apply.pi-rpc"),
        releaseQualified: false,
        schemaVersion: 1,
      },
    ],
    [
      "integration.plan.pi-rpc",
      {
        integration: "pi-rpc",
        method: "integration.plan.pi-rpc",
        plan: {
          createdAt: "2026-08-17T12:00:00.000Z",
          expiresAt: "2026-08-17T12:05:00.000Z",
          integration: "pi-rpc",
          planBytes: 1536,
          planDigest: digestFixture("e"),
          planId: "plan_pi_rpc_01",
          target: {
            adapter: "pi-rpc",
            adapterVersion: "pi-rpc-adapter-v1",
            conversationPolicyRevision: "pi-probe-v1",
            entry: {
              identity: authorizationIdentity.entryFileIdentity,
              path: "/opt/maia/pi/dist/cli.js",
              sha256: digestFixture("b"),
            },
            interpreter: {
              architecture: "arm64",
              identity: authorizationIdentity.interpreterFileIdentity,
              path: "/opt/homebrew/opt/node@24/bin/node",
              sha256: digestFixture("c"),
              version: "24.19.0",
            },
            ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
            packageClosure: {
              closureSha256: digestFixture("a"),
              entryCount: 128,
              manifestFormat: "maia.pi-package-closure/v1",
              manifestSha256: digestFixture("d"),
              packageName: "@mariozechner/pi-coding-agent",
              packageRoot: "/opt/maia/pi",
              packageVersion: "0.52.9",
              totalBytes: "1048576",
            },
            vouchPolicyRevision: "vouch-v1",
          },
        },
        releaseQualified: false,
        schemaVersion: 1,
      },
    ],
    [
      "integration.remove.pi-rpc",
      {
        authorization: { ...authorizationIdentity, state: "revoked" },
        delivery: "new",
        integration: "pi-rpc",
        invalidatedIssuedPermits: 0,
        method: "integration.remove.pi-rpc",
        outcome: "revoked",
        receipt: receiptFixture("integration.remove.pi-rpc"),
        releaseQualified: false,
        remainingUnsettledPermits: 0,
        schemaVersion: 1,
      },
    ],
    [
      "integration.status.pi-rpc",
      {
        integration: "pi-rpc",
        items: [
          {
            authorizationAvailable: false,
            nextAction: "plan_and_apply",
            reason: "no_authorization",
          },
        ],
        method: "integration.status.pi-rpc",
        releaseQualified: false,
        schemaVersion: 1,
      },
    ],
  ] as const);
  const client = createLocalNodeClient({
    request(envelope) {
      const payload = envelope.payload as {
        readonly method: string;
        readonly parameters: unknown;
      };
      observed.push(payload);
      const result = results.get(payload.method);
      if (result === undefined) throw new Error("Unexpected Pi RPC method.");
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(observed.length)}`,
        payload: { ok: true, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

  const plan = await client.planPiRpcIntegration(
    { integration: "pi-rpc" },
    { messageId: "request_pi_plan" },
  );
  const applied = await client.applyPiRpcIntegration(
    { commandId: "command_apply", planId: "plan_pi_rpc_01" },
    { messageId: "request_pi_apply" },
  );
  const status = await client.statusPiRpcIntegration(
    { integration: "pi-rpc" },
    { messageId: "request_pi_status" },
  );
  const removed = await client.removePiRpcIntegration(
    { commandId: "command_remove", integration: "pi-rpc" },
    { messageId: "request_pi_remove" },
  );

  assert.deepEqual(
    observed.map(({ method }) => method),
    [
      "integration.plan.pi-rpc",
      "integration.apply.pi-rpc",
      "integration.status.pi-rpc",
      "integration.remove.pi-rpc",
    ],
  );
  assert.equal(plan.plan.target.interpreter.version, "24.19.0");
  assert.equal(
    plan.plan.target.packageClosure.manifestFormat,
    "maia.pi-package-closure/v1",
  );
  assert.equal(applied.authorization.ownerKinds[0], "pi-rpc-probe");
  assert.deepEqual(applied.authorization.ownerKinds, [
    "pi-rpc-probe",
    "pi-rpc-session",
  ]);
  assert.equal(status.items[0]?.authorizationAvailable, false);
  assert.equal(removed.outcome, "revoked");
});
