import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../storage/schema/migrations.js";
import { NodeRuntimeError } from "../../../errors.js";

import {
  applyCodexIntegrationAuthorization,
  applyIntegrationAuthorization,
  beginIntegrationRevocation,
  createCodexIntegrationPlan,
  createIntegrationPlan,
  dispatchCodexIntegrationPermit,
  dispatchIntegrationPermit,
  issueIntegrationPermit,
  readCodexPlan,
  readIntegrationPlan,
  showCodexIntegrationAuthorization,
  showIntegrationAuthorization,
  type VendorIntegration,
  type VendorOwnerKind,
} from "./index.js";

const policy = {
  adapterVersion: "claude-agent-sdk-v1",
  sandboxPolicyRevision: "adr-009-claude-read-v1",
  vouchPolicyRevision: "adr-009-claude-vouch-v1",
} as const;

const target = (ownerKinds: readonly string[]) => ({
  ...policy,
  executableIdentity: { device: "16777234", inode: "42", sizeBytes: "4096" },
  executablePath: "/state/integrations/claude-code/abc/claude",
  executableSha256: "c".repeat(64),
  ownerKinds,
});

const openDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-09-29T00:00:00.000Z");
  return database;
};

const failureCode = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof NodeRuntimeError ? error.code : "unexpected";
  }
  return undefined;
};

const seedCodex = (database: DatabaseSync): void => {
  createCodexIntegrationPlan(database, {
    commandId: "command_plan_codex",
    planId: "plan_codex",
    recordedAt: "2026-09-29T00:00:01.000Z",
    requestDigest: "digest_plan_codex",
    target: {
      ...target(["codex-probe", "codex-session"]),
      executablePath: "/opt/codex/bin/codex",
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply_codex",
    planId: "plan_codex",
    policy,
    recordedAt: "2026-09-29T00:00:02.000Z",
    requestDigest: "digest_apply_codex",
  });
};

const seedClaudeCode = (database: DatabaseSync) => {
  const planned = createIntegrationPlan(database, {
    commandId: "command_plan_claude",
    integration: "claude-code",
    planId: "plan_claude",
    recordedAt: "2026-09-29T00:00:03.000Z",
    requestDigest: "digest_plan_claude",
    target: target(["claude-code-session"]),
  });
  const applied = applyIntegrationAuthorization(database, {
    commandId: "command_apply_claude",
    integration: "claude-code",
    planId: "plan_claude",
    policy,
    recordedAt: "2026-09-29T00:00:04.000Z",
    requestDigest: "digest_apply_claude",
  });
  return { applied, planned };
};

/** Accepts any vendor's owner kind so storage can prove it rejects a foreign one. */
const issueClaudePermit = (
  database: DatabaseSync,
  ownerKind: VendorOwnerKind,
) =>
  issueIntegrationPermit<VendorIntegration>(database, {
    commandId: `command_issue_${ownerKind}`,
    fenceId: "fence_claude",
    integration: "claude-code",
    ownerKind,
    policy,
    recordedAt: "2026-09-29T00:00:05.000Z",
    requestDigest: `digest_issue_${ownerKind}`,
    scopeCommandId: "command_session_claude",
    scopeSessionId: "session_claude",
  });

describe("Claude Code integration authorization storage", () => {
  it("stores a Claude Code plan and authorization beside Codex without sharing them", () => {
    const database = openDatabase();
    seedCodex(database);
    const { applied, planned } = seedClaudeCode(database);
    const planJson = database
      .prepare(
        "SELECT plan_json AS planJson FROM integration_authorization_plans WHERE plan_id = 'plan_claude'",
      )
      .get() as { readonly planJson: string };

    expect(planned.method).toBe("integration.plan.claude-code");
    expect(planned.plan.target.adapter).toBe("claude-code");
    expect(JSON.parse(planJson.planJson)).toMatchObject({
      integration: "claude-code",
      target: { adapter: "claude-code", ownerKinds: ["claude-code-session"] },
    });
    expect(applied.method).toBe("integration.apply.claude-code");
    expect(applied.authorization.revision).toBe("2");
    expect(
      showCodexIntegrationAuthorization(database)?.authorization,
    ).toMatchObject({ planId: "plan_codex", revision: "1", state: "active" });
    expect(
      showIntegrationAuthorization(database, "claude-code")?.authorization,
    ).toMatchObject({ planId: "plan_claude", revision: "2", state: "active" });
    expect(readCodexPlan(database, "plan_claude")).toBeUndefined();
    expect(
      readIntegrationPlan(database, {
        integration: "claude-code",
        planId: "plan_codex",
      }),
    ).toBeUndefined();
    database.close();
  });

  it("rejects cross-integration plans, applies, owner kinds, and permits", () => {
    const database = openDatabase();
    seedCodex(database);
    seedClaudeCode(database);
    const issued = issueClaudePermit(database, "claude-code-session");

    expect(issued.permit.ownerKind).toBe("claude-code-session");
    expect(
      failureCode(() =>
        createIntegrationPlan(database, {
          commandId: "command_plan_mixed",
          integration: "claude-code",
          planId: "plan_mixed",
          recordedAt: "2026-09-29T00:00:06.000Z",
          requestDigest: "digest_plan_mixed",
          target: target(["codex-session"]),
        }),
      ),
    ).toBe("storage_failed");
    expect(
      failureCode(() =>
        applyCodexIntegrationAuthorization(database, {
          commandId: "command_apply_claude_as_codex",
          planId: "plan_claude",
          policy,
          recordedAt: "2026-09-29T00:00:06.000Z",
          requestDigest: "digest_apply_claude_as_codex",
        }),
      ),
    ).toBe("resource_not_found");
    expect(
      failureCode(() => issueClaudePermit(database, "codex-session")),
    ).toBe("storage_failed");
    expect(
      failureCode(() =>
        dispatchCodexIntegrationPermit(database, {
          commandId: "command_dispatch_as_codex",
          permitId: issued.permit.id,
          policy,
          recordedAt: "2026-09-29T00:00:06.000Z",
          requestDigest: "digest_dispatch_as_codex",
          revision: "2",
        }),
      ),
    ).toBe("resource_not_found");
    expect(
      dispatchIntegrationPermit(database, {
        commandId: "command_dispatch_claude",
        integration: "claude-code",
        permitId: issued.permit.id,
        policy,
        recordedAt: "2026-09-29T00:00:06.000Z",
        requestDigest: "digest_dispatch_claude",
        revision: "2",
      }).permit.state,
    ).toBe("dispatching");
    database.close();
  });

  it("revokes Claude Code while the Codex authorization stays active", () => {
    const database = openDatabase();
    seedCodex(database);
    seedClaudeCode(database);
    issueClaudePermit(database, "claude-code-session");
    const revoking = beginIntegrationRevocation(database, {
      commandId: "command_remove_claude",
      integration: "claude-code",
      recordedAt: "2026-09-29T00:00:07.000Z",
      requestDigest: "digest_remove_claude",
    });

    expect(revoking.method).toBe("integration.remove.claude-code");
    expect(revoking.invalidatedIssuedPermits).toBe(1);
    expect(revoking.authorization.state).toBe("revoking");
    expect(
      showCodexIntegrationAuthorization(database)?.authorization.state,
    ).toBe("active");
    database.close();
  });
});
