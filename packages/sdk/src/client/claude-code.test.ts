import assert from "node:assert/strict";
import test from "node:test";

import { createLocalNodeClient, MAIA_PROTOCOL_VERSION } from "../index.js";

const identity = {
  integration: "claude-code",
  releaseQualified: false,
  schemaVersion: 1,
} as const;
const authorization = {
  adapterVersion: "claude-agent-sdk-v1",
  executableSha256: "c".repeat(64),
  ownerKinds: ["claude-code-session"],
  planDigest: "d".repeat(64),
  planId: "plan_claude_code_01",
  revision: "1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_claude",
  createdAt: "2026-09-29T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: "receipt_claude",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "claude-code", type: "integration-authorization" },
  updatedAt: "2026-09-29T12:00:00.000Z",
});

const results = new Map<string, unknown>([
  [
    "integration.apply.claude-code",
    {
      ...identity,
      authorization: { ...authorization, state: "active" },
      delivery: "new",
      method: "integration.apply.claude-code",
      outcome: "applied",
      receipt: receipt("integration.apply.claude-code"),
    },
  ],
  [
    "integration.plan.claude-code",
    {
      ...identity,
      method: "integration.plan.claude-code",
      plan: {
        createdAt: "2026-09-29T12:00:00.000Z",
        expiresAt: "2026-09-29T12:05:00.000Z",
        integration: "claude-code",
        planBytes: 540,
        planDigest: authorization.planDigest,
        planId: authorization.planId,
        target: {
          adapter: "claude-code",
          adapterVersion: authorization.adapterVersion,
          executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
          executablePath: "/state/integrations/claude-code/claude",
          executableSha256: authorization.executableSha256,
          ownerKinds: ["claude-code-session"],
          sandboxPolicyRevision: authorization.sandboxPolicyRevision,
          vouchPolicyRevision: authorization.vouchPolicyRevision,
        },
      },
    },
  ],
  [
    "integration.remove.claude-code",
    {
      ...identity,
      authorization: { ...authorization, state: "revoked" },
      delivery: "new",
      invalidatedIssuedPermits: 0,
      method: "integration.remove.claude-code",
      outcome: "revoked",
      receipt: receipt("integration.remove.claude-code"),
      remainingUnsettledPermits: 0,
    },
  ],
  [
    "integration.status.claude-code",
    {
      ...identity,
      items: [
        {
          authorizationAvailable: false,
          nextAction: "plan_and_apply",
          reason: "no_authorization",
        },
      ],
      method: "integration.status.claude-code",
    },
  ],
]);

void test("routes the four Claude Code authorization operations", async () => {
  const methods: string[] = [];
  const client = createLocalNodeClient({
    request(envelope) {
      const { method } = envelope.payload as { readonly method: string };
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result: results.get(method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const plan = await client.planClaudeCodeIntegration(
    { integration: "claude-code" },
    { messageId: "request_plan" },
  );
  const applied = await client.applyClaudeCodeIntegration(
    { commandId: "command_claude", planId: plan.plan.planId },
    { messageId: "request_apply" },
  );
  await client.statusClaudeCodeIntegration(
    { integration: "claude-code" },
    { messageId: "request_status" },
  );
  await client.removeClaudeCodeIntegration(
    { commandId: "command_claude", integration: "claude-code" },
    { messageId: "request_remove" },
  );
  assert.deepEqual(methods, [
    "integration.plan.claude-code",
    "integration.apply.claude-code",
    "integration.status.claude-code",
    "integration.remove.claude-code",
  ]);
  assert.deepEqual(applied.authorization.ownerKinds, ["claude-code-session"]);
});
