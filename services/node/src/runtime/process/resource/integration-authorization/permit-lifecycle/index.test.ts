import { describe, expect, it } from "vitest";

import { makeMigratedTestDatabase } from "../../../../../testing/database/index.js";
import {
  applyCodexIntegrationAuthorization,
  createCodexIntegrationPlan,
} from "../index.js";

import {
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  settleCodexIntegrationPermit,
  startCodexIntegrationPermit,
} from "./index.js";

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

describe("permit lifecycle scope", () => {
  it("walks one Codex permit from issue to settle and replays each step", () => {
    const database = makeMigratedTestDatabase("2026-08-16T00:00:00.000Z");
    createCodexIntegrationPlan(database, {
      commandId: "command_plan_lifecycle",
      planId: "plan_lifecycle",
      recordedAt: "2026-08-16T09:00:00.000Z",
      requestDigest: "digest-plan-lifecycle",
      target: {
        adapterVersion: policy.adapterVersion,
        executableIdentity: {
          device: "16777234",
          inode: "123456789",
          sizeBytes: "1048576",
        },
        executablePath: "/opt/maia/bin/codex",
        executableSha256:
          "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        ownerKinds: ["codex-probe", "codex-session"],
        sandboxPolicyRevision: policy.sandboxPolicyRevision,
        vouchPolicyRevision: policy.vouchPolicyRevision,
      },
    });
    applyCodexIntegrationAuthorization(database, {
      commandId: "command_apply_lifecycle",
      planId: "plan_lifecycle",
      policy,
      recordedAt: "2026-08-16T09:00:01.000Z",
      requestDigest: "digest-apply-lifecycle",
    });

    const issueInput = {
      commandId: "command_issue_lifecycle",
      fenceId: "fence_lifecycle",
      ownerKind: "codex-probe",
      policy,
      recordedAt: "2026-08-16T09:00:02.000Z",
      requestDigest: "digest-issue-lifecycle",
      scopeCommandId: "scope_lifecycle",
    } as const;
    const issued = issueCodexIntegrationPermit(database, issueInput);
    expect(issued.delivery).toBe("new");
    expect(issued.permit.state).toBe("issued");
    expect(issueCodexIntegrationPermit(database, issueInput)).toEqual({
      ...issued,
      delivery: "duplicate",
    });

    const dispatchInput = {
      commandId: "command_dispatch_lifecycle",
      permitId: issued.permit.id,
      policy,
      recordedAt: "2026-08-16T09:00:02.100Z",
      requestDigest: "digest-dispatch-lifecycle",
      revision: "1",
    } as const;
    const dispatched = dispatchCodexIntegrationPermit(database, dispatchInput);
    expect(dispatched.permit.state).toBe("dispatching");
    expect(dispatchCodexIntegrationPermit(database, dispatchInput)).toEqual({
      ...dispatched,
      delivery: "duplicate",
    });

    const startInput = {
      commandId: "command_start_lifecycle",
      permitId: issued.permit.id,
      policy,
      processTreeId: "tree_lifecycle",
      recordedAt: "2026-08-16T09:00:02.200Z",
      requestDigest: "digest-start-lifecycle",
      revision: "1",
    } as const;
    const started = startCodexIntegrationPermit(database, startInput);
    expect(started.permit.state).toBe("started");
    expect(startCodexIntegrationPermit(database, startInput)).toEqual({
      ...started,
      delivery: "duplicate",
    });

    const settleInput = {
      commandId: "command_settle_lifecycle",
      permitId: issued.permit.id,
      reason: "completed",
      recordedAt: "2026-08-16T09:00:04.000Z",
      requestDigest: "digest-settle-lifecycle",
    } as const;
    const settled = settleCodexIntegrationPermit(database, settleInput);
    expect(settled.permit).toMatchObject({
      id: issued.permit.id,
      state: "terminal",
      terminalReason: "completed",
    });
    expect(settleCodexIntegrationPermit(database, settleInput)).toEqual({
      ...settled,
      delivery: "duplicate",
    });
    database.close();
  });
});
