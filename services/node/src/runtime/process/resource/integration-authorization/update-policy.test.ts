import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../storage/schema/index.js";
import { NodeRuntimeError } from "../../../errors/index.js";

import {
  applyCodexIntegrationAuthorization,
  beginCodexIntegrationRevocation,
  createCodexIntegrationPlan,
  settleCodexIntegrationRevocation,
} from "./index.js";
import { readUpdatePolicy, setUpdatePolicy } from "./update-policy.js";

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const database = (): DatabaseSync => {
  const opened = new DatabaseSync(":memory:");
  configureDatabase(opened);
  applyMigrations(opened, LATEST_SCHEMA_VERSION, "2026-10-23T00:00:00.000Z");
  return opened;
};

/** Plans and applies the one Codex target, as `maia integration plan` then `apply` do. */
const approve = (opened: DatabaseSync, name: string, minute: number): void => {
  const at = (second: number) =>
    `2026-10-23T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
  createCodexIntegrationPlan(opened, {
    commandId: `command_plan_${name}`,
    planId: `plan_${name}`,
    recordedAt: at(0),
    requestDigest: `digest-plan-${name}`,
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: "/opt/maia/bin/codex",
      executableSha256: "0123456789abcdef".repeat(4),
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });
  applyCodexIntegrationAuthorization(opened, {
    commandId: `command_apply_${name}`,
    planId: `plan_${name}`,
    policy,
    recordedAt: at(1),
    requestDigest: `digest-apply-${name}`,
  });
};

const remove = (opened: DatabaseSync, minute: number): void => {
  const at = (second: number) =>
    `2026-10-23T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
  beginCodexIntegrationRevocation(opened, {
    commandId: "command_remove_begin",
    recordedAt: at(0),
    requestDigest: "digest-remove-begin",
  });
  settleCodexIntegrationRevocation(opened, {
    commandId: "command_remove_settle",
    outcome: "revoked",
    recordedAt: at(1),
    requestDigest: "digest-remove-settle",
  });
};

const refusal = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error instanceof NodeRuntimeError ? error.code : error;
  }
  return undefined;
};

describe("integration update policy", () => {
  it("is absent until an authorization is active, then defaults to notify", () => {
    const opened = database();
    expect(readUpdatePolicy(opened, "codex")).toBeUndefined();
    approve(opened, "first", 0);
    expect(readUpdatePolicy(opened, "codex")).toEqual({
      authorizationRevision: 1,
      policy: "notify",
      policyRevision: 0,
    });
    expect(readUpdatePolicy(opened, "claude-code")).toBeUndefined();
  });

  it("changes only against the policy and authorization revision it was read at", () => {
    const opened = database();
    approve(opened, "first", 0);
    const input = {
      authorizationRevision: 1,
      expectedPolicyRevision: 0,
      integration: "codex",
      policy: "off",
    } as const;
    expect(setUpdatePolicy(opened, input)).toEqual({
      authorizationRevision: 1,
      policy: "off",
      policyRevision: 1,
    });
    expect(refusal(() => setUpdatePolicy(opened, input))).toBe(
      "storage_conflict",
    );
    expect(
      refusal(() =>
        setUpdatePolicy(opened, {
          ...input,
          authorizationRevision: 2,
          expectedPolicyRevision: 1,
        }),
      ),
    ).toBe("storage_conflict");
    expect(readUpdatePolicy(opened, "codex")?.policy).toBe("off");
  });

  it("refuses to change a policy when no authorization is active", () => {
    const opened = database();
    expect(
      refusal(() =>
        setUpdatePolicy(opened, {
          authorizationRevision: 1,
          expectedPolicyRevision: 0,
          integration: "codex",
          policy: "off",
        }),
      ),
    ).toBe("storage_conflict");
  });

  it("carries the policy to the next approval, and a remove ends it", () => {
    const opened = database();
    approve(opened, "first", 0);
    setUpdatePolicy(opened, {
      authorizationRevision: 1,
      expectedPolicyRevision: 0,
      integration: "codex",
      policy: "off",
    });
    approve(opened, "second", 1);
    expect(readUpdatePolicy(opened, "codex")).toEqual({
      authorizationRevision: 2,
      policy: "off",
      policyRevision: 1,
    });
    remove(opened, 2);
    expect(readUpdatePolicy(opened, "codex")).toBeUndefined();
    approve(opened, "third", 3);
    expect(readUpdatePolicy(opened, "codex")).toEqual({
      authorizationRevision: 3,
      policy: "notify",
      policyRevision: 0,
    });
  });
});
