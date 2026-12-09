import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  integrationApplyClaudeCodeResultSchema,
  integrationPlanClaudeCodeParametersSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationRemoveClaudeCodeParametersSchema,
  integrationRemoveClaudeCodeResultSchema,
  integrationStatusClaudeCodeResultSchema,
} from "./claude-code-contract.js";
import { INTEGRATION_AUTHORIZATION_SCHEMA_VERSION } from "./version.js";

const digest = "c".repeat(64);
const planDigest = "d".repeat(64);
const identity = {
  adapterVersion: "claude-agent-sdk-v1",
  executableSha256: digest,
  ownerKinds: ["claude-code-session"],
  planDigest,
  planId: "plan_claude_code_01",
  revision: "1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;
const resultIdentity = {
  integration: "claude-code",
  releaseQualified: false,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_claude_01",
  createdAt: "2026-09-29T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: "receipt_claude_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "claude-code", type: "integration-authorization" },
  updatedAt: "2026-09-29T12:00:00.000Z",
});

const planResult = {
  ...resultIdentity,
  method: "integration.plan.claude-code",
  plan: {
    createdAt: "2026-09-29T12:00:00.000Z",
    expiresAt: "2026-09-29T12:05:00.000Z",
    integration: "claude-code",
    planBytes: 540,
    planDigest,
    planId: "plan_claude_code_01",
    target: {
      adapter: "claude-code",
      adapterVersion: "claude-agent-sdk-v1",
      executableIdentity: {
        device: "16777234",
        inode: "42",
        sizeBytes: "223821616",
      },
      executablePath: "/Users/me/.maia/state/integrations/claude-code/claude",
      executableSha256: digest,
      ownerKinds: ["claude-code-session"],
      sandboxPolicyRevision: "adr-009-claude-read-v1",
      vouchPolicyRevision: "adr-009-claude-vouch-v1",
    },
  },
} as const;

const withOwnerKinds = (ownerKinds: readonly string[]) => ({
  ...planResult,
  plan: {
    ...planResult.plan,
    target: { ...planResult.plan.target, ownerKinds },
  },
});

describe("Claude Code integration authorization protocol", () => {
  it("accepts the four operations with a session-only owner", () => {
    expect(
      integrationPlanClaudeCodeParametersSchema.safeParse({
        integration: "claude-code",
      }).success,
    ).toBe(true);
    expect(
      integrationPlanClaudeCodeResultSchema.safeParse(planResult).success,
    ).toBe(true);
    expect(
      integrationApplyClaudeCodeResultSchema.safeParse({
        ...resultIdentity,
        authorization: { ...identity, state: "active" },
        delivery: "new",
        method: "integration.apply.claude-code",
        outcome: "applied",
        receipt: receipt("integration.apply.claude-code"),
      }).success,
    ).toBe(true);
    expect(
      integrationStatusClaudeCodeResultSchema.safeParse({
        ...resultIdentity,
        items: [
          {
            authorizationAvailable: false,
            nextAction: "plan_and_apply",
            reason: "no_authorization",
          },
        ],
        method: "integration.status.claude-code",
      }).success,
    ).toBe(true);
    expect(
      integrationRemoveClaudeCodeResultSchema.safeParse({
        ...resultIdentity,
        authorization: { ...identity, state: "revoked" },
        delivery: "new",
        invalidatedIssuedPermits: 0,
        method: "integration.remove.claude-code",
        outcome: "revoked",
        receipt: receipt("integration.remove.claude-code"),
        remainingUnsettledPermits: 0,
      }).success,
    ).toBe(true);
  });

  it("accepts a sign-in owner beside the Session owner, and an earlier approval without it", () => {
    expect(
      [["claude-code-session"], ["claude-code-login", "claude-code-session"]]
        .map(withOwnerKinds)
        .map(
          (value) =>
            integrationPlanClaudeCodeResultSchema.safeParse(value).success,
        ),
    ).toEqual([true, true]);
  });

  it("rejects Codex owner kinds, a Codex adapter and a mislabelled integration", () => {
    const withTarget = (patch: Record<string, unknown>) => ({
      ...planResult,
      plan: {
        ...planResult.plan,
        target: { ...planResult.plan.target, ...patch },
      },
    });
    const invalid = [
      withTarget({ ownerKinds: ["codex-session"] }),
      withTarget({ ownerKinds: ["claude-code-session", "codex-probe"] }),
      withTarget({ ownerKinds: ["claude-code-login"] }),
      withTarget({ ownerKinds: ["claude-code-session", "claude-code-login"] }),
      withTarget({ adapter: "codex" }),
      { ...planResult, integration: "codex" },
      { ...planResult, method: "integration.plan.codex" },
    ];
    expect(
      invalid.map(
        (value) =>
          integrationPlanClaudeCodeResultSchema.safeParse(value).success,
      ),
    ).toEqual(invalid.map(() => false));
    expect(
      integrationRemoveClaudeCodeParametersSchema.safeParse({
        commandId: "command_1",
        integration: "codex",
      }).success,
    ).toBe(false);
  });

  it("routes through the local Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "integration.status.claude-code",
        parameters: { integration: "claude-code" },
      }).success,
    ).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(planResult).success).toBe(
      true,
    );
  });
});
