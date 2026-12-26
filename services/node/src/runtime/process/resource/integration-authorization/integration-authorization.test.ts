import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS } from "@maiaos/protocol";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../storage/schema/index.js";
import {
  makeMigratedTestDatabase,
  shadowTableWithLooseCopy,
} from "../../../../testing/database/index.js";
import { NodeRuntimeError } from "../../../errors/index.js";

import {
  applyCodexIntegrationAuthorization,
  applyIntegrationAuthorization,
  beginCodexIntegrationRevocation,
  beginIntegrationRevocation,
  createCodexIntegrationPlan,
  createIntegrationPlan,
  dispatchCodexIntegrationPermit,
  dispatchIntegrationPermit,
  integrationAuthorizationStoragePolicy,
  issueCodexIntegrationPermit,
  issueIntegrationPermit,
  listCodexRevokingPermitWork,
  listUnsettledPermits,
  readCodexPlan,
  readIntegrationPlan,
  settleCodexIntegrationPermit,
  settleCodexIntegrationRevocation,
  showCodexIntegrationAuthorization,
  showIntegrationAuthorization,
  startCodexIntegrationPermit,
  type VendorIntegration,
  type VendorOwnerKind,
} from "./index.js";

const roots: string[] = [];

const policyV1 = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

const policyV2 = {
  adapterVersion: "codex-0.148.0",
  sandboxPolicyRevision: "sandbox-v2",
  vouchPolicyRevision: "vouch-v2",
} as const;

const targetForPolicy = (
  policy: {
    readonly adapterVersion: string;
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  },
  ownerKinds: readonly ("codex-probe" | "codex-session")[] = [
    "codex-probe",
    "codex-session",
  ],
) => ({
  adapterVersion: policy.adapterVersion,
  executableIdentity: {
    device: "16777234",
    inode: "123456789",
    sizeBytes: "1048576",
  },
  executablePath: "/opt/maia/bin/codex",
  executableSha256:
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  ownerKinds,
  sandboxPolicyRevision: policy.sandboxPolicyRevision,
  vouchPolicyRevision: policy.vouchPolicyRevision,
});

const createDatabase = (path = ":memory:"): DatabaseSync => {
  if (path === ":memory:") {
    return makeMigratedTestDatabase("2026-08-16T00:00:00.000Z");
  }
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-08-16T00:00:00.000Z");
  return database;
};

const dropPlanImmutabilityTriggers = (database: DatabaseSync): void => {
  database.exec(`
    DROP TRIGGER integration_authorization_plans_immutable_update;
    DROP TRIGGER integration_authorization_plans_immutable_delete;
  `);
};

const expectNodeRuntimeError = (
  run: () => unknown,
  code: NodeRuntimeError["code"],
): void => {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(NodeRuntimeError);
  expect((failure as NodeRuntimeError).code).toBe(code);
};

const createPlan = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly planId: string;
    readonly recordedAt: string;
    readonly requestDigest: string;
    readonly target?: ReturnType<typeof targetForPolicy>;
  },
) =>
  createCodexIntegrationPlan(database, {
    commandId: input.commandId,
    planId: input.planId,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
    target: input.target ?? targetForPolicy(policyV1),
  });

const applyPlan = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly planId: string;
    readonly policy?: {
      readonly adapterVersion: string;
      readonly sandboxPolicyRevision: string;
      readonly vouchPolicyRevision: string;
    };
    readonly recordedAt: string;
    readonly requestDigest: string;
  },
) =>
  applyCodexIntegrationAuthorization(database, {
    commandId: input.commandId,
    planId: input.planId,
    policy: input.policy ?? policyV1,
    recordedAt: input.recordedAt,
    requestDigest: input.requestDigest,
  });

const expectPlanCorruptAfterTamper = (
  tamper: (database: DatabaseSync) => void,
): void => {
  const database = createDatabase();
  createPlan(database, {
    commandId: "command_plan_corrupt_seed",
    planId: "plan_corrupt_01",
    recordedAt: "2026-08-16T10:30:00.000Z",
    requestDigest: "digest-plan-corrupt-seed",
  });
  dropPlanImmutabilityTriggers(database);
  tamper(database);
  expectNodeRuntimeError(
    () => readCodexPlan(database, "plan_corrupt_01"),
    "storage_corrupt",
  );
  expectNodeRuntimeError(
    () =>
      applyPlan(database, {
        commandId: "command_apply_corrupt_01",
        planId: "plan_corrupt_01",
        recordedAt: "2026-08-16T10:30:01.000Z",
        requestDigest: "digest-apply-corrupt-01",
      }),
    "storage_corrupt",
  );
  database.close();
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const databaseWithUnknownOwnerKindPermit = (
  dispatched: boolean,
): DatabaseSync => {
  const database = createDatabase();
  createPlan(database, {
    commandId: "command_plan_owner_kind",
    planId: "plan_owner_kind",
    recordedAt: "2026-08-16T18:00:00.000Z",
    requestDigest: "digest-plan-owner-kind",
  });
  applyPlan(database, {
    commandId: "command_apply_owner_kind",
    planId: "plan_owner_kind",
    recordedAt: "2026-08-16T18:00:01.000Z",
    requestDigest: "digest-apply-owner-kind",
  });
  const issued = issueCodexIntegrationPermit(database, {
    commandId: "command_issue_owner_kind",
    fenceId: "fence_owner_kind",
    ownerKind: "codex-probe",
    policy: policyV1,
    recordedAt: "2026-08-16T18:00:02.000Z",
    requestDigest: "digest-issue-owner-kind",
    scopeCommandId: "scope_owner_kind",
  });
  if (dispatched) {
    dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_owner_kind",
      permitId: issued.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T18:00:02.500Z",
      requestDigest: "digest-dispatch-owner-kind",
      revision: "1",
    });
  }
  shadowTableWithLooseCopy(database, "integration_authorization_permits");
  database.exec(
    "UPDATE temp.integration_authorization_permits SET owner_kind = 'unknown'",
  );
  return database;
};

describe("integration authorization storage", () => {
  it("stores a bounded five-minute Codex plan with stable command replay", () => {
    const database = createDatabase();
    const created = createPlan(database, {
      commandId: "command_plan_01",
      planId: "plan_codex_01",
      recordedAt: "2026-08-16T10:00:00.000Z",
      requestDigest: "digest-plan-01",
    });
    const duplicate = createPlan(database, {
      commandId: "command_plan_01",
      planId: "plan_codex_01",
      recordedAt: "2026-08-16T10:00:00.000Z",
      requestDigest: "digest-plan-01",
    });
    const persisted = readCodexPlan(database, "plan_codex_01");

    expect(created.delivery).toBe("new");
    expect(created.plan).toMatchObject({
      expiresAt: "2026-08-16T10:05:00.000Z",
      integration: "codex",
      planId: "plan_codex_01",
      target: {
        adapter: "codex",
        ownerKinds: ["codex-probe", "codex-session"],
      },
    });
    expect(created.plan.planBytes).toBeLessThanOrEqual(
      integrationAuthorizationStoragePolicy.maxPlanBytes,
    );
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(persisted).toEqual(created.plan);

    expectNodeRuntimeError(
      () =>
        createPlan(database, {
          commandId: "command_plan_large",
          planId: "plan_too_large",
          recordedAt: "2026-08-16T10:00:00.000Z",
          requestDigest: "digest-plan-too-large",
          target: {
            ...targetForPolicy(policyV1),
            executablePath: `/opt/maia/bin/${"x".repeat(9000)}`,
          },
        }),
      "storage_failed",
    );
    database.close();
  });

  it("denies persisted plan updates and deletes after creation", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_immutable_01",
      planId: "plan_immutable_01",
      recordedAt: "2026-08-16T10:20:00.000Z",
      requestDigest: "digest-plan-immutable-01",
    });

    expect(() =>
      database
        .prepare(
          "UPDATE integration_authorization_plans SET plan_digest = ? WHERE plan_id = ?",
        )
        .run("f".repeat(64), "plan_immutable_01"),
    ).toThrow(/immutable/u);
    expect(() =>
      database
        .prepare(
          "DELETE FROM integration_authorization_plans WHERE plan_id = ?",
        )
        .run("plan_immutable_01"),
    ).toThrow(/immutable/u);
    database.close();
  });

  it("fails closed when persisted plan digest, bytes, or duplicated columns are tampered", () => {
    expectPlanCorruptAfterTamper((database) => {
      database
        .prepare(
          `UPDATE integration_authorization_plans
             SET plan_digest = ?
           WHERE plan_id = ?`,
        )
        .run("0".repeat(64), "plan_corrupt_01");
    });
    expectPlanCorruptAfterTamper((database) => {
      database
        .prepare(
          `UPDATE integration_authorization_plans
             SET plan_bytes = plan_bytes + 1
           WHERE plan_id = ?`,
        )
        .run("plan_corrupt_01");
    });
    expectPlanCorruptAfterTamper((database) => {
      database
        .prepare(
          `UPDATE integration_authorization_plans
             SET executable_path = '/tmp/codex'
           WHERE plan_id = ?`,
        )
        .run("plan_corrupt_01");
    });
  });

  // A hang guard: 2.2–2.8 s at load 10.5; 3× the slowest, rounded up.
  it("fails closed for malformed persisted JSON shapes", () => {
    const malformedPlanJson = createDatabase();
    createPlan(malformedPlanJson, {
      commandId: "command_plan_shape_01",
      planId: "plan_shape_01",
      recordedAt: "2026-08-16T10:40:00.000Z",
      requestDigest: "digest-plan-shape-01",
    });
    dropPlanImmutabilityTriggers(malformedPlanJson);
    malformedPlanJson
      .prepare(
        `UPDATE integration_authorization_plans
           SET plan_json = '{"integration":"codex","target":[]}'
         WHERE plan_id = ?`,
      )
      .run("plan_shape_01");
    expectNodeRuntimeError(
      () => readCodexPlan(malformedPlanJson, "plan_shape_01"),
      "storage_corrupt",
    );
    expectNodeRuntimeError(
      () =>
        applyPlan(malformedPlanJson, {
          commandId: "command_apply_shape_01",
          planId: "plan_shape_01",
          recordedAt: "2026-08-16T10:40:01.000Z",
          requestDigest: "digest-apply-shape-01",
        }),
      "storage_corrupt",
    );
    malformedPlanJson.close();

    const malformedOwnerKindsPlan = createDatabase();
    createPlan(malformedOwnerKindsPlan, {
      commandId: "command_plan_shape_02",
      planId: "plan_shape_02",
      recordedAt: "2026-08-16T10:41:00.000Z",
      requestDigest: "digest-plan-shape-02",
    });
    dropPlanImmutabilityTriggers(malformedOwnerKindsPlan);
    malformedOwnerKindsPlan
      .prepare(
        `UPDATE integration_authorization_plans
           SET owner_kinds_json = '{"owner":"codex-probe"}'
         WHERE plan_id = ?`,
      )
      .run("plan_shape_02");
    expectNodeRuntimeError(
      () => readCodexPlan(malformedOwnerKindsPlan, "plan_shape_02"),
      "storage_corrupt",
    );
    malformedOwnerKindsPlan.close();

    const malformedOwnerKindsAuthorization = createDatabase();
    createPlan(malformedOwnerKindsAuthorization, {
      commandId: "command_plan_shape_03",
      planId: "plan_shape_03",
      recordedAt: "2026-08-16T10:42:00.000Z",
      requestDigest: "digest-plan-shape-03",
    });
    applyPlan(malformedOwnerKindsAuthorization, {
      commandId: "command_apply_shape_03",
      planId: "plan_shape_03",
      recordedAt: "2026-08-16T10:42:01.000Z",
      requestDigest: "digest-apply-shape-03",
    });
    malformedOwnerKindsAuthorization
      .prepare(
        `UPDATE integration_authorization_revisions
           SET owner_kinds_json = '{"owner":"codex-probe"}'
         WHERE authorization_revision = 1`,
      )
      .run();
    expectNodeRuntimeError(
      () =>
        issueCodexIntegrationPermit(malformedOwnerKindsAuthorization, {
          commandId: "command_issue_shape_03",
          fenceId: "fence_shape_03",
          ownerKind: "codex-probe",
          policy: policyV1,
          recordedAt: "2026-08-16T10:42:02.000Z",
          requestDigest: "digest-issue-shape-03",
          scopeCommandId: "scope_shape_03",
        }),
      "storage_corrupt",
    );
    malformedOwnerKindsAuthorization.close();
  }, 10_000);

  it("applies with replay and rejects backward or stale plan-policy transitions", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_apply_01",
      planId: "plan_apply_01",
      recordedAt: "2026-08-16T10:00:00.000Z",
      requestDigest: "digest-plan-apply-01",
    });
    const applied = applyPlan(database, {
      commandId: "command_apply_01",
      planId: "plan_apply_01",
      recordedAt: "2026-08-16T10:00:01.000Z",
      requestDigest: "digest-apply-01",
    });
    const replay = applyPlan(database, {
      commandId: "command_apply_01",
      planId: "plan_apply_01",
      recordedAt: "2026-08-16T10:00:01.000Z",
      requestDigest: "digest-apply-01",
    });
    expect(applied.delivery).toBe("new");
    expect(applied.authorization).toMatchObject({
      revision: "1",
      state: "active",
    });
    expect(replay).toEqual({ ...applied, delivery: "duplicate" });

    createPlan(database, {
      commandId: "command_plan_apply_02",
      planId: "plan_apply_02",
      recordedAt: "2026-08-16T10:01:00.000Z",
      requestDigest: "digest-plan-apply-02",
      target: targetForPolicy(policyV2),
    });
    expectNodeRuntimeError(
      () =>
        applyPlan(database, {
          commandId: "command_apply_stale",
          planId: "plan_apply_02",
          policy: policyV1,
          recordedAt: "2026-08-16T10:01:01.000Z",
          requestDigest: "digest-apply-stale",
        }),
      "storage_conflict",
    );
    expectNodeRuntimeError(
      () =>
        applyPlan(database, {
          commandId: "command_apply_backward",
          planId: "plan_apply_02",
          policy: policyV2,
          recordedAt: "2026-08-16T10:00:59.000Z",
          requestDigest: "digest-apply-backward",
        }),
      "storage_conflict",
    );
    database.close();
  });

  it("blocks authorization replacement while unsettled permits remain", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_replace_01",
      planId: "plan_replace_01",
      recordedAt: "2026-08-16T11:00:00.000Z",
      requestDigest: "digest-plan-replace-01",
    });
    applyPlan(database, {
      commandId: "command_apply_replace_01",
      planId: "plan_replace_01",
      recordedAt: "2026-08-16T11:00:01.000Z",
      requestDigest: "digest-apply-replace-01",
    });
    issueCodexIntegrationPermit(database, {
      commandId: "command_issue_replace_01",
      fenceId: "fence_replace_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T11:00:02.000Z",
      requestDigest: "digest-issue-replace-01",
      scopeCommandId: "scope_replace_01",
    });

    createPlan(database, {
      commandId: "command_plan_replace_02",
      planId: "plan_replace_02",
      recordedAt: "2026-08-16T11:00:03.000Z",
      requestDigest: "digest-plan-replace-02",
      target: targetForPolicy(policyV2),
    });
    expectNodeRuntimeError(
      () =>
        applyPlan(database, {
          commandId: "command_apply_replace_blocked",
          planId: "plan_replace_02",
          policy: policyV2,
          recordedAt: "2026-08-16T11:00:04.000Z",
          requestDigest: "digest-apply-replace-blocked",
        }),
      "storage_conflict",
    );
    database.close();
  });

  it("enforces owner-kind allowlist, saturation, and permit lifecycle expiry boundaries", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_permit_01",
      planId: "plan_permit_01",
      recordedAt: "2026-08-16T12:00:00.000Z",
      requestDigest: "digest-plan-permit-01",
      target: targetForPolicy(policyV1, ["codex-session"]),
    });
    applyPlan(database, {
      commandId: "command_apply_permit_01",
      planId: "plan_permit_01",
      recordedAt: "2026-08-16T12:00:01.000Z",
      requestDigest: "digest-apply-permit-01",
    });

    expectNodeRuntimeError(
      () =>
        issueCodexIntegrationPermit(database, {
          commandId: "command_issue_disallowed_owner",
          fenceId: "fence_disallowed_owner",
          ownerKind: "codex-probe",
          policy: policyV1,
          recordedAt: "2026-08-16T12:00:02.000Z",
          requestDigest: "digest-issue-disallowed-owner",
          scopeCommandId: "scope_disallowed_owner",
        }),
      "storage_conflict",
    );

    createPlan(database, {
      commandId: "command_plan_permit_02",
      planId: "plan_permit_02",
      recordedAt: "2026-08-16T12:10:00.000Z",
      requestDigest: "digest-plan-permit-02",
      target: targetForPolicy(policyV1),
    });
    applyPlan(database, {
      commandId: "command_apply_permit_02",
      planId: "plan_permit_02",
      recordedAt: "2026-08-16T12:10:01.000Z",
      requestDigest: "digest-apply-permit-02",
    });

    const permits = Array.from({ length: 8 }, (_, index) =>
      issueCodexIntegrationPermit(database, {
        commandId: `command_issue_${String(index)}`,
        fenceId: `fence_${String(index)}`,
        ownerKind: "codex-probe",
        policy: policyV1,
        recordedAt: "2026-08-16T12:10:02.000Z",
        requestDigest: `digest-issue-${String(index)}`,
        scopeCommandId: `scope_command_${String(index)}`,
      }),
    );
    expect(permits.every((entry) => entry.permit.state === "issued")).toBe(
      true,
    );
    expectNodeRuntimeError(
      () =>
        issueCodexIntegrationPermit(database, {
          commandId: "command_issue_overflow",
          fenceId: "fence_overflow",
          ownerKind: "codex-probe",
          policy: policyV1,
          recordedAt: "2026-08-16T12:10:02.000Z",
          requestDigest: "digest-issue-overflow",
          scopeCommandId: "scope_command_overflow",
        }),
      "saturated",
    );

    const boundaryExpired = dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_expired_boundary",
      permitId: permits[0]?.permit.id ?? "",
      policy: policyV1,
      recordedAt: "2026-08-16T12:10:17.000Z",
      requestDigest: "digest-dispatch-expired-boundary",
      revision: "2",
    });
    expect(boundaryExpired.permit).toMatchObject({
      id: permits[0]?.permit.id,
      state: "terminal",
      terminalReason: "expired",
    });

    const dispatching = dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_for_expired_start",
      permitId: permits[1]?.permit.id ?? "",
      policy: policyV1,
      recordedAt: "2026-08-16T12:10:02.500Z",
      requestDigest: "digest-dispatch-for-expired-start",
      revision: "2",
    });
    expect(dispatching.permit.state).toBe("dispatching");
    const expiredAtStart = startCodexIntegrationPermit(database, {
      commandId: "command_start_expired_after_dispatch",
      permitId: permits[1]?.permit.id ?? "",
      policy: policyV1,
      processTreeId: "tree_expired_after_dispatch",
      recordedAt: "2026-08-16T12:10:17.000Z",
      requestDigest: "digest-start-expired-after-dispatch",
      revision: "2",
    });
    expect(expiredAtStart.permit).toMatchObject({
      id: permits[1]?.permit.id,
      state: "dispatching",
    });
    database.close();
  });

  it("bounds each owner kind on its own: a read's probe issues beside eight Session permits (D-372)", () => {
    const perKind =
      integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerOwnerKind;
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_kinds_01",
      planId: "plan_kinds_01",
      recordedAt: "2026-08-16T12:20:00.000Z",
      requestDigest: "digest-plan-kinds-01",
    });
    applyPlan(database, {
      commandId: "command_apply_kinds_01",
      planId: "plan_kinds_01",
      recordedAt: "2026-08-16T12:20:01.000Z",
      requestDigest: "digest-apply-kinds-01",
    });
    const issue = (ownerKind: "codex-probe" | "codex-session", name: string) =>
      issueCodexIntegrationPermit(database, {
        commandId: `command_issue_${name}`,
        fenceId: `fence_${name}`,
        ownerKind,
        policy: policyV1,
        recordedAt: "2026-08-16T12:20:02.000Z",
        requestDigest: `digest-issue-${name}`,
        scopeCommandId: `scope_command_${name}`,
        ...(ownerKind === "codex-session"
          ? { scopeSessionId: `session_${name}` }
          : {}),
      });

    const indexes = Array.from({ length: perKind }, (_, index) => index);
    indexes.forEach((index) =>
      issue("codex-session", `session_${String(index)}`),
    );
    // Eight running Sessions hold their permits; a read still launches.
    expect(issue("codex-probe", "probe_0").permit.state).toBe("issued");
    expectNodeRuntimeError(
      () => issue("codex-session", "session_overflow"),
      "saturated",
    );
    indexes
      .slice(1)
      .forEach((index) => issue("codex-probe", `probe_${String(index)}`));
    expectNodeRuntimeError(
      () => issue("codex-probe", "probe_overflow"),
      "saturated",
    );

    // The count a client reads tops out at the bound its schema accepts.
    const total =
      integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerAuthorization;
    expect(total).toBe(MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS);
    expect(
      showCodexIntegrationAuthorization(database)?.activeUnsettledPermits,
    ).toBe(total);
    database.close();
  });

  it("fences stale authorization and policy revisions during dispatch/start", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_stale_01",
      planId: "plan_stale_01",
      recordedAt: "2026-08-16T13:00:00.000Z",
      requestDigest: "digest-plan-stale-01",
    });
    applyPlan(database, {
      commandId: "command_apply_stale_01",
      planId: "plan_stale_01",
      recordedAt: "2026-08-16T13:00:01.000Z",
      requestDigest: "digest-apply-stale-01",
    });
    const oldPermit = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_old",
      fenceId: "fence_old",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T13:00:03.500Z",
      requestDigest: "digest-issue-old",
      scopeCommandId: "scope_old",
    });

    const staleRevision = dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_stale_revision",
      permitId: oldPermit.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T13:00:03.600Z",
      requestDigest: "digest-dispatch-stale-revision",
      revision: "2",
    });
    expect(staleRevision.permit).toMatchObject({
      state: "terminal",
      terminalReason: "stale_revision",
    });

    const newPermit = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_new",
      fenceId: "fence_new",
      ownerKind: "codex-session",
      policy: policyV1,
      recordedAt: "2026-08-16T13:00:03.700Z",
      requestDigest: "digest-issue-new",
      scopeCommandId: "scope_new",
      scopeSessionId: "session_new",
    });
    const stalePolicy = dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_stale_policy",
      permitId: newPermit.permit.id,
      policy: policyV2,
      recordedAt: "2026-08-16T13:00:03.800Z",
      requestDigest: "digest-dispatch-stale-policy",
      revision: "1",
    });
    expect(stalePolicy.permit).toMatchObject({
      state: "terminal",
      terminalReason: "stale_policy",
    });
    database.close();
  });

  it("keeps denied START dispatching and allows later clean completion without fencing active authorization", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_start_denied_completion_01",
      planId: "plan_start_denied_completion_01",
      recordedAt: "2026-08-16T13:10:00.000Z",
      requestDigest: "digest-plan-start-denied-completion-01",
    });
    applyPlan(database, {
      commandId: "command_apply_start_denied_completion_01",
      planId: "plan_start_denied_completion_01",
      recordedAt: "2026-08-16T13:10:01.000Z",
      requestDigest: "digest-apply-start-denied-completion-01",
    });
    const issued = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_start_denied_completion_01",
      fenceId: "fence_start_denied_completion_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T13:10:02.000Z",
      requestDigest: "digest-issue-start-denied-completion-01",
      scopeCommandId: "scope_start_denied_completion_01",
    });
    dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_start_denied_completion_01",
      permitId: issued.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T13:10:02.100Z",
      requestDigest: "digest-dispatch-start-denied-completion-01",
      revision: "1",
    });

    const deniedStart = startCodexIntegrationPermit(database, {
      commandId: "command_start_start_denied_completion_01",
      permitId: issued.permit.id,
      policy: policyV1,
      processTreeId: "tree_start_denied_completion_01",
      recordedAt: "2026-08-16T13:10:17.000Z",
      requestDigest: "digest-start-start-denied-completion-01",
      revision: "1",
    });
    expect(deniedStart.permit).toMatchObject({
      id: issued.permit.id,
      state: "dispatching",
    });
    const deniedRowRaw = database
      .prepare(
        `SELECT state AS state, terminal_reason AS terminalReason
         FROM integration_authorization_permits
         WHERE permit_id = ?`,
      )
      .get(issued.permit.id) as {
      readonly state: string;
      readonly terminalReason: null | string;
    };
    const deniedRow = {
      state: deniedRowRaw.state,
      terminalReason: deniedRowRaw.terminalReason ?? undefined,
    };
    expect(deniedRow).toEqual({
      state: "dispatching",
      terminalReason: undefined,
    });

    const completed = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_start_denied_completion_01",
      permitId: issued.permit.id,
      reason: "completed",
      recordedAt: "2026-08-16T13:10:04.100Z",
      requestDigest: "digest-settle-start-denied-completion-01",
    });
    expect(completed.permit).toMatchObject({
      id: issued.permit.id,
      state: "terminal",
      terminalReason: "completed",
    });
    expect(
      showCodexIntegrationAuthorization(database)?.authorization.state,
    ).toBe("active");
    database.close();
  });

  it("settles cleanup_unknown with atomic authorization fencing and idempotent replay", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_atomic_cleanup_unknown_01",
      planId: "plan_atomic_cleanup_unknown_01",
      recordedAt: "2026-08-16T13:20:00.000Z",
      requestDigest: "digest-plan-atomic-cleanup-unknown-01",
    });
    applyPlan(database, {
      commandId: "command_apply_atomic_cleanup_unknown_01",
      planId: "plan_atomic_cleanup_unknown_01",
      recordedAt: "2026-08-16T13:20:01.000Z",
      requestDigest: "digest-apply-atomic-cleanup-unknown-01",
    });
    const issued = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_atomic_cleanup_unknown_01",
      fenceId: "fence_atomic_cleanup_unknown_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T13:20:02.000Z",
      requestDigest: "digest-issue-atomic-cleanup-unknown-01",
      scopeCommandId: "scope_atomic_cleanup_unknown_01",
    });
    dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_atomic_cleanup_unknown_01",
      permitId: issued.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T13:20:02.100Z",
      requestDigest: "digest-dispatch-atomic-cleanup-unknown-01",
      revision: "1",
    });
    startCodexIntegrationPermit(database, {
      commandId: "command_start_atomic_cleanup_unknown_01",
      permitId: issued.permit.id,
      policy: policyV1,
      processTreeId: "tree_atomic_cleanup_unknown_01",
      recordedAt: "2026-08-16T13:20:02.150Z",
      requestDigest: "digest-start-atomic-cleanup-unknown-01",
      revision: "1",
    });

    const recordedAt = "2026-08-16T13:20:02.200Z";
    const settled = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_atomic_cleanup_unknown_01",
      permitId: issued.permit.id,
      reason: "cleanup_unknown",
      recordedAt,
      requestDigest: "digest-settle-atomic-cleanup-unknown-01",
    });
    expect(settled.permit).toMatchObject({
      id: issued.permit.id,
      state: "terminal",
      terminalReason: "cleanup_unknown",
    });
    const authorizationRow = database
      .prepare(
        `SELECT
           state AS state,
           revocation_started_at AS revocationStartedAt,
           cleanup_unknown_at AS cleanupUnknownAt
         FROM integration_authorization_revisions
         WHERE authorization_revision = 1`,
      )
      .get() as {
      readonly cleanupUnknownAt: null | string;
      readonly revocationStartedAt: null | string;
      readonly state: string;
    };
    expect(authorizationRow).toEqual({
      cleanupUnknownAt: recordedAt,
      revocationStartedAt: recordedAt,
      state: "cleanup_unknown",
    });

    const replay = settleCodexIntegrationPermit(database, {
      commandId: "command_settle_atomic_cleanup_unknown_01",
      permitId: issued.permit.id,
      reason: "cleanup_unknown",
      recordedAt,
      requestDigest: "digest-settle-atomic-cleanup-unknown-01",
    });
    expect(replay).toEqual({ ...settled, delivery: "duplicate" });
    database.close();
  });

  it("settles a permit that never reached START as failed or expired, never cleanup_unknown", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_never_started_01",
      planId: "plan_never_started_01",
      recordedAt: "2026-08-16T13:25:00.000Z",
      requestDigest: "digest-plan-never-started-01",
    });
    applyPlan(database, {
      commandId: "command_apply_never_started_01",
      planId: "plan_never_started_01",
      recordedAt: "2026-08-16T13:25:01.000Z",
      requestDigest: "digest-apply-never-started-01",
    });
    const dispatched = (suffix: string, at: string) => {
      const issued = issueCodexIntegrationPermit(database, {
        commandId: `command_issue_never_started_${suffix}`,
        fenceId: `fence_never_started_${suffix}`,
        ownerKind: "codex-probe",
        policy: policyV1,
        recordedAt: at,
        requestDigest: `digest-issue-never-started-${suffix}`,
        scopeCommandId: `scope_never_started_${suffix}`,
      });
      dispatchCodexIntegrationPermit(database, {
        commandId: `command_dispatch_never_started_${suffix}`,
        permitId: issued.permit.id,
        policy: policyV1,
        recordedAt: at,
        requestDigest: `digest-dispatch-never-started-${suffix}`,
        revision: "1",
      });
      return issued.permit.id;
    };
    const settle = (permitId: string, suffix: string, at: string) =>
      settleCodexIntegrationPermit(database, {
        commandId: `command_settle_never_started_${suffix}`,
        permitId,
        reason: "cleanup_unknown",
        recordedAt: at,
        requestDigest: `digest-settle-never-started-${suffix}`,
      }).permit.terminalReason;
    const late = dispatched("late", "2026-08-16T13:25:02.000Z");
    const early = dispatched("early", "2026-08-16T13:25:03.000Z");

    expect(settle(early, "early", "2026-08-16T13:25:03.500Z")).toBe("failed");
    expect(settle(late, "late", "2026-08-16T13:25:17.500Z")).toBe("expired");
    expect(
      database
        .prepare(
          "SELECT state FROM integration_authorization_revisions WHERE authorization_revision = 1",
        )
        .get(),
    ).toEqual({ state: "active" });
    database.close();
  });

  it("fails closed and rolls back permit terminalization when cleanup_unknown fencing is impossible", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_cleanup_unknown_rollback_01",
      planId: "plan_cleanup_unknown_rollback_01",
      recordedAt: "2026-08-16T13:30:00.000Z",
      requestDigest: "digest-plan-cleanup-unknown-rollback-01",
    });
    applyPlan(database, {
      commandId: "command_apply_cleanup_unknown_rollback_01",
      planId: "plan_cleanup_unknown_rollback_01",
      recordedAt: "2026-08-16T13:30:01.000Z",
      requestDigest: "digest-apply-cleanup-unknown-rollback-01",
    });
    const issued = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_cleanup_unknown_rollback_01",
      fenceId: "fence_cleanup_unknown_rollback_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T13:30:02.000Z",
      requestDigest: "digest-issue-cleanup-unknown-rollback-01",
      scopeCommandId: "scope_cleanup_unknown_rollback_01",
    });
    dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_cleanup_unknown_rollback_01",
      permitId: issued.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T13:30:02.100Z",
      requestDigest: "digest-dispatch-cleanup-unknown-rollback-01",
      revision: "1",
    });
    startCodexIntegrationPermit(database, {
      commandId: "command_start_cleanup_unknown_rollback_01",
      permitId: issued.permit.id,
      policy: policyV1,
      processTreeId: "tree_cleanup_unknown_rollback_01",
      recordedAt: "2026-08-16T13:30:02.120Z",
      requestDigest: "digest-start-cleanup-unknown-rollback-01",
      revision: "1",
    });
    database
      .prepare(
        `UPDATE integration_authorization_revisions
         SET state = 'revoked',
             revocation_started_at = ?,
             terminalized_at = ?,
             cleanup_unknown_at = NULL,
             updated_at = ?
         WHERE authorization_revision = 1`,
      )
      .run(
        "2026-08-16T13:30:02.150Z",
        "2026-08-16T13:30:02.160Z",
        "2026-08-16T13:30:02.160Z",
      );

    expectNodeRuntimeError(
      () =>
        settleCodexIntegrationPermit(database, {
          commandId: "command_settle_cleanup_unknown_rollback_01",
          permitId: issued.permit.id,
          reason: "cleanup_unknown",
          recordedAt: "2026-08-16T13:30:02.200Z",
          requestDigest: "digest-settle-cleanup-unknown-rollback-01",
        }),
      "storage_conflict",
    );
    const permitRowRaw = database
      .prepare(
        `SELECT state AS state, terminal_reason AS terminalReason
         FROM integration_authorization_permits
         WHERE permit_id = ?`,
      )
      .get(issued.permit.id) as {
      readonly state: string;
      readonly terminalReason: null | string;
    };
    const permitRow = {
      state: permitRowRaw.state,
      terminalReason: permitRowRaw.terminalReason ?? undefined,
    };
    expect(permitRow).toEqual({
      state: "started",
      terminalReason: undefined,
    });
    database.close();
  });

  it("enforces monotonic timestamps for issue/dispatch/start/settle/revoke", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_time_01",
      planId: "plan_time_01",
      recordedAt: "2026-08-16T14:00:00.000Z",
      requestDigest: "digest-plan-time-01",
    });
    applyPlan(database, {
      commandId: "command_apply_time_01",
      planId: "plan_time_01",
      recordedAt: "2026-08-16T14:00:01.000Z",
      requestDigest: "digest-apply-time-01",
    });

    expectNodeRuntimeError(
      () =>
        issueCodexIntegrationPermit(database, {
          commandId: "command_issue_backwards",
          fenceId: "fence_issue_backwards",
          ownerKind: "codex-probe",
          policy: policyV1,
          recordedAt: "2026-08-16T13:59:59.000Z",
          requestDigest: "digest-issue-backwards",
          scopeCommandId: "scope_issue_backwards",
        }),
      "storage_conflict",
    );

    const issued = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_time_01",
      fenceId: "fence_time_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T14:00:02.000Z",
      requestDigest: "digest-issue-time-01",
      scopeCommandId: "scope_time_01",
    });
    expectNodeRuntimeError(
      () =>
        dispatchCodexIntegrationPermit(database, {
          commandId: "command_dispatch_backwards",
          permitId: issued.permit.id,
          policy: policyV1,
          recordedAt: "2026-08-16T14:00:01.999Z",
          requestDigest: "digest-dispatch-backwards",
          revision: "1",
        }),
      "storage_conflict",
    );

    const dispatched = dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_time_01",
      permitId: issued.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T14:00:02.100Z",
      requestDigest: "digest-dispatch-time-01",
      revision: "1",
    });
    expect(dispatched.permit.state).toBe("dispatching");
    expectNodeRuntimeError(
      () =>
        startCodexIntegrationPermit(database, {
          commandId: "command_start_backwards",
          permitId: issued.permit.id,
          policy: policyV1,
          processTreeId: "tree_backwards",
          recordedAt: "2026-08-16T14:00:02.050Z",
          requestDigest: "digest-start-backwards",
          revision: "1",
        }),
      "storage_conflict",
    );

    const started = startCodexIntegrationPermit(database, {
      commandId: "command_start_time_01",
      permitId: issued.permit.id,
      policy: policyV1,
      processTreeId: "tree_time_01",
      recordedAt: "2026-08-16T14:00:02.200Z",
      requestDigest: "digest-start-time-01",
      revision: "1",
    });
    expect(started.permit.state).toBe("started");
    expectNodeRuntimeError(
      () =>
        settleCodexIntegrationPermit(database, {
          commandId: "command_settle_backwards",
          permitId: issued.permit.id,
          reason: "completed",
          recordedAt: "2026-08-16T14:00:02.150Z",
          requestDigest: "digest-settle-backwards",
        }),
      "storage_conflict",
    );
    expectNodeRuntimeError(
      () =>
        beginCodexIntegrationRevocation(database, {
          commandId: "command_revoke_before_latest_permit_lifecycle",
          recordedAt: "2026-08-16T14:00:02.150Z",
          requestDigest: "digest-revoke-before-latest-permit-lifecycle",
        }),
      "storage_conflict",
    );

    expectNodeRuntimeError(
      () =>
        beginCodexIntegrationRevocation(database, {
          commandId: "command_revoke_backwards",
          recordedAt: "2026-08-16T13:59:59.000Z",
          requestDigest: "digest-revoke-backwards",
        }),
      "storage_conflict",
    );
    beginCodexIntegrationRevocation(database, {
      commandId: "command_revoke_monotonic_01",
      recordedAt: "2026-08-16T14:00:02.300Z",
      requestDigest: "digest-revoke-monotonic-01",
    });
    settleCodexIntegrationPermit(database, {
      commandId: "command_settle_monotonic_01",
      permitId: issued.permit.id,
      reason: "completed",
      recordedAt: "2026-08-16T14:00:02.500Z",
      requestDigest: "digest-settle-monotonic-01",
    });
    expectNodeRuntimeError(
      () =>
        settleCodexIntegrationRevocation(database, {
          commandId: "command_revoke_settle_backdated_lifecycle",
          outcome: "revoked",
          recordedAt: "2026-08-16T14:00:02.400Z",
          requestDigest: "digest-revoke-settle-backdated-lifecycle",
        }),
      "storage_conflict",
    );
    const settled = settleCodexIntegrationRevocation(database, {
      commandId: "command_revoke_settle_monotonic_01",
      outcome: "revoked",
      recordedAt: "2026-08-16T14:00:02.600Z",
      requestDigest: "digest-revoke-settle-monotonic-01",
    });
    expect(settled.authorization.state).toBe("revoked");
    database.close();
  });

  it("rejects terminal permits whose terminal timestamp precedes lifecycle timestamps", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_terminal_check_01",
      planId: "plan_terminal_check_01",
      recordedAt: "2026-08-16T14:10:00.000Z",
      requestDigest: "digest-plan-terminal-check-01",
    });
    applyPlan(database, {
      commandId: "command_apply_terminal_check_01",
      planId: "plan_terminal_check_01",
      recordedAt: "2026-08-16T14:10:01.000Z",
      requestDigest: "digest-apply-terminal-check-01",
    });
    expect(() =>
      database
        .prepare(
          `INSERT INTO integration_authorization_permits(
            permit_id, integration, authorization_revision, owner_kind,
            scope_command_id, scope_session_id, executable_sha256,
            adapter_version, sandbox_policy_revision, vouch_policy_revision,
            fence_id, state, issued_at, issued_at_ms, expires_at, expires_at_ms,
            terminal_at, terminal_at_ms, terminal_reason
          ) VALUES (
            ?, 'codex', 1, 'codex-probe', ?, NULL, ?, ?, ?, ?, ?, 'terminal',
            ?, ?, ?, ?, ?, ?, ?
          )`,
        )
        .run(
          "permit_terminal_check_invalid",
          "scope_terminal_check_invalid",
          targetForPolicy(policyV1).executableSha256,
          policyV1.adapterVersion,
          policyV1.sandboxPolicyRevision,
          policyV1.vouchPolicyRevision,
          "fence_terminal_check_invalid",
          "2026-08-16T14:10:02.000Z",
          Date.parse("2026-08-16T14:10:02.000Z"),
          "2026-08-16T14:10:04.000Z",
          Date.parse("2026-08-16T14:10:04.000Z"),
          "2026-08-16T14:10:01.900Z",
          Date.parse("2026-08-16T14:10:01.900Z"),
          "failed",
        ),
    ).toThrow();
    database.close();
  });

  it("invalidates issued permits during revocation and retains dispatching work for cleanup", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_revoke_01",
      planId: "plan_revoke_01",
      recordedAt: "2026-08-16T15:00:00.000Z",
      requestDigest: "digest-plan-revoke-01",
    });
    applyPlan(database, {
      commandId: "command_apply_revoke",
      planId: "plan_revoke_01",
      recordedAt: "2026-08-16T15:00:01.000Z",
      requestDigest: "digest-apply-revoke",
    });
    const issued = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_revoke_issued",
      fenceId: "fence_revoke_issued",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T15:00:02.000Z",
      requestDigest: "digest-issue-revoke-issued",
      scopeCommandId: "scope_revoke_issued",
    });
    const dispatching = issueCodexIntegrationPermit(database, {
      commandId: "command_issue_revoke_dispatching",
      fenceId: "fence_revoke_dispatching",
      ownerKind: "codex-session",
      policy: policyV1,
      recordedAt: "2026-08-16T15:00:02.100Z",
      requestDigest: "digest-issue-revoke-dispatching",
      scopeCommandId: "scope_revoke_dispatching",
      scopeSessionId: "session_revoke_dispatching",
    });
    dispatchCodexIntegrationPermit(database, {
      commandId: "command_dispatch_revoke_dispatching",
      permitId: dispatching.permit.id,
      policy: policyV1,
      recordedAt: "2026-08-16T15:00:02.200Z",
      requestDigest: "digest-dispatch-revoke-dispatching",
      revision: "1",
    });

    const revoking = beginCodexIntegrationRevocation(database, {
      commandId: "command_revoke_begin",
      recordedAt: "2026-08-16T15:00:03.000Z",
      requestDigest: "digest-revoke-begin",
    });
    expect(revoking).toMatchObject({
      authorization: { revision: "1", state: "revoking" },
      invalidatedIssuedPermits: 1,
    });
    const issuedRow = database
      .prepare(
        `SELECT state AS state, terminal_reason AS terminalReason
         FROM integration_authorization_permits WHERE permit_id = ?`,
      )
      .get(issued.permit.id) as {
      readonly state: string;
      readonly terminalReason: string;
    };
    expect(issuedRow).toEqual({
      state: "terminal",
      terminalReason: "revoked_before_start",
    });
    const pending = listCodexRevokingPermitWork(database, "1");
    expect(pending).toEqual([
      expect.objectContaining({
        id: dispatching.permit.id,
        state: "dispatching",
      }),
    ]);

    expectNodeRuntimeError(
      () =>
        settleCodexIntegrationRevocation(database, {
          commandId: "command_revoke_settle_revoked",
          outcome: "revoked",
          recordedAt: "2026-08-16T15:00:03.200Z",
          requestDigest: "digest-revoke-settle-revoked",
        }),
      "storage_conflict",
    );
    const cleanupUnknown = settleCodexIntegrationRevocation(database, {
      commandId: "command_revoke_settle_unknown",
      outcome: "cleanup_unknown",
      recordedAt: "2026-08-16T15:00:03.300Z",
      requestDigest: "digest-revoke-settle-unknown",
    });
    expect(cleanupUnknown.authorization.state).toBe("cleanup_unknown");

    createPlan(database, {
      commandId: "command_plan_revoke_blocked",
      planId: "plan_revoke_blocked",
      recordedAt: "2026-08-16T15:00:04.000Z",
      requestDigest: "digest-plan-revoke-blocked",
      target: targetForPolicy(policyV2),
    });
    expectNodeRuntimeError(
      () =>
        applyPlan(database, {
          commandId: "command_apply_blocked_cleanup_unknown",
          planId: "plan_revoke_blocked",
          policy: policyV2,
          recordedAt: "2026-08-16T15:00:04.100Z",
          requestDigest: "digest-apply-blocked-cleanup-unknown",
        }),
      "storage_conflict",
    );
    database.close();
  });

  it("compacts terminal permits to 30 days and 10,000 rows", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_compaction_01",
      planId: "plan_compaction_01",
      recordedAt: "2026-08-16T16:00:00.000Z",
      requestDigest: "digest-plan-compaction-01",
    });
    applyPlan(database, {
      commandId: "command_apply_compaction",
      planId: "plan_compaction_01",
      recordedAt: "2026-08-16T16:00:01.000Z",
      requestDigest: "digest-apply-compaction",
    });

    const insertTerminal = database.prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, scope_session_id, executable_sha256,
        adapter_version, sandbox_policy_revision, vouch_policy_revision,
        fence_id, state, issued_at, issued_at_ms, expires_at, expires_at_ms,
        terminal_at, terminal_at_ms, terminal_reason
      ) VALUES (?, 'codex', 1, 'codex-probe', ?, NULL, ?, ?, ?, ?, ?, 'terminal', ?, ?, ?, ?, ?, ?, ?)`,
    );
    const nowMs = Date.parse("2026-08-16T16:01:00.000Z");
    Array.from({ length: 10_020 }, (_, index) => index).forEach((index) => {
      const terminalMs = nowMs - index * 1000;
      const issuedMs = terminalMs - 1000;
      insertTerminal.run(
        `permit_terminal_${String(index)}`,
        `scope_terminal_${String(index)}`,
        targetForPolicy(policyV1).executableSha256,
        policyV1.adapterVersion,
        policyV1.sandboxPolicyRevision,
        policyV1.vouchPolicyRevision,
        `fence_terminal_${String(index)}`,
        new Date(issuedMs).toISOString(),
        issuedMs,
        new Date(issuedMs + 2000).toISOString(),
        issuedMs + 2000,
        new Date(terminalMs).toISOString(),
        terminalMs,
        "completed",
      );
    });
    const oldMs =
      nowMs - integrationAuthorizationStoragePolicy.terminalRetentionMs - 1000;
    insertTerminal.run(
      "permit_terminal_old",
      "scope_terminal_old",
      targetForPolicy(policyV1).executableSha256,
      policyV1.adapterVersion,
      policyV1.sandboxPolicyRevision,
      policyV1.vouchPolicyRevision,
      "fence_terminal_old",
      new Date(oldMs - 1000).toISOString(),
      oldMs - 1000,
      new Date(oldMs + 1000).toISOString(),
      oldMs + 1000,
      new Date(oldMs).toISOString(),
      oldMs,
      "completed",
    );

    issueCodexIntegrationPermit(database, {
      commandId: "command_issue_compaction_trigger",
      fenceId: "fence_compaction_trigger",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T16:01:00.000Z",
      requestDigest: "digest-issue-compaction-trigger",
      scopeCommandId: "scope_compaction_trigger",
    });

    const terminalCount = (
      database
        .prepare(
          `SELECT COUNT(*) AS value
           FROM integration_authorization_permits
           WHERE integration = 'codex' AND state = 'terminal'`,
        )
        .get() as { readonly value: number }
    ).value;
    expect(terminalCount).toBeLessThanOrEqual(
      integrationAuthorizationStoragePolicy.maxTerminalPermits,
    );
    const oldRow = database
      .prepare(
        "SELECT permit_id AS permitId FROM integration_authorization_permits WHERE permit_id = 'permit_terminal_old'",
      )
      .get();
    expect(oldRow).toBeUndefined();
    const rollups = (
      database
        .prepare(
          `SELECT SUM(count) AS value
           FROM integration_authorization_permit_rollups
           WHERE integration = 'codex'`,
        )
        .get() as { readonly value: null | number }
    ).value;
    expect(rollups ?? 0).toBeGreaterThan(0);
    database.close();
  });

  it("rejects oversized private identifiers and policy fields", () => {
    const database = createDatabase();
    expectNodeRuntimeError(
      () =>
        createPlan(database, {
          commandId: "c".repeat(200),
          planId: "plan_limits_01",
          recordedAt: "2026-08-16T17:00:00.000Z",
          requestDigest: "digest-limits-01",
        }),
      "storage_failed",
    );
    createPlan(database, {
      commandId: "command_plan_limits_02",
      planId: "plan_limits_02",
      recordedAt: "2026-08-16T17:00:00.000Z",
      requestDigest: "digest-limits-02",
    });
    expectNodeRuntimeError(
      () =>
        applyPlan(database, {
          commandId: "command_apply_limits_02",
          planId: "plan_limits_02",
          policy: {
            adapterVersion: "a".repeat(200),
            sandboxPolicyRevision: "sandbox-v1",
            vouchPolicyRevision: "vouch-v1",
          },
          recordedAt: "2026-08-16T17:00:01.000Z",
          requestDigest: "digest-apply-limits-02",
        }),
      "storage_failed",
    );
    expectNodeRuntimeError(
      () =>
        createPlan(database, {
          commandId: "command_plan_limits_relative_path",
          planId: "plan_limits_relative_path",
          recordedAt: "2026-08-16T17:00:02.000Z",
          requestDigest: "digest-limits-relative-path",
          target: {
            ...targetForPolicy(policyV1),
            executablePath: "opt/maia/bin/codex",
          },
        }),
      "storage_failed",
    );
    expectNodeRuntimeError(
      () =>
        createPlan(database, {
          commandId: "command_plan_limits_dot_path",
          planId: "plan_limits_dot_path",
          recordedAt: "2026-08-16T17:00:02.100Z",
          requestDigest: "digest-limits-dot-path",
          target: {
            ...targetForPolicy(policyV1),
            executablePath: "/opt/maia/../maia/bin/codex",
          },
        }),
      "storage_failed",
    );
    expectNodeRuntimeError(
      () =>
        createPlan(database, {
          commandId: "command_plan_limits_nul_path",
          planId: "plan_limits_nul_path",
          recordedAt: "2026-08-16T17:00:02.200Z",
          requestDigest: "digest-limits-nul-path",
          target: {
            ...targetForPolicy(policyV1),
            executablePath: "/opt/maia/bin/codex\0",
          },
        }),
      "storage_failed",
    );
    database.close();
  });

  it("persists replay across restart and never records runtime launch artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-integration-auth-"));
    roots.push(root);
    const databasePath = join(root, "node.sqlite");
    const first = createDatabase(databasePath);
    createPlan(first, {
      commandId: "command_plan_restart_01",
      planId: "plan_restart_01",
      recordedAt: "2026-08-16T18:00:00.000Z",
      requestDigest: "digest-plan-restart-01",
    });
    applyPlan(first, {
      commandId: "command_apply_restart_01",
      planId: "plan_restart_01",
      recordedAt: "2026-08-16T18:00:01.000Z",
      requestDigest: "digest-apply-restart-01",
    });
    const issued = issueCodexIntegrationPermit(first, {
      commandId: "command_issue_restart_01",
      fenceId: "fence_restart_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T18:00:02.000Z",
      requestDigest: "digest-issue-restart-01",
      scopeCommandId: "scope_restart_01",
    });
    first.close();

    const second = createDatabase(databasePath);
    const replay = issueCodexIntegrationPermit(second, {
      commandId: "command_issue_restart_01",
      fenceId: "fence_restart_01",
      ownerKind: "codex-probe",
      policy: policyV1,
      recordedAt: "2026-08-16T18:00:02.000Z",
      requestDigest: "digest-issue-restart-01",
      scopeCommandId: "scope_restart_01",
    });
    expect(replay).toEqual({ ...issued, delivery: "duplicate" });

    const runtimeActivations = (
      second
        .prepare("SELECT COUNT(*) AS value FROM session_runtime_activations")
        .get() as { readonly value: number }
    ).value;
    expect(runtimeActivations).toBe(0);
    const latest = showCodexIntegrationAuthorization(second);
    expect(latest?.authorization.state).toBe("active");
    second.close();
  });
});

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
  const database = makeMigratedTestDatabase("2026-09-29T00:00:00.000Z");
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

  it("refuses an aged terminal permit with an unknown reason instead of rolling it up", () => {
    const database = createDatabase();
    createPlan(database, {
      commandId: "command_plan_unknown_reason",
      planId: "plan_unknown_reason",
      recordedAt: "2026-08-16T19:00:00.000Z",
      requestDigest: "digest-plan-unknown-reason",
    });
    applyPlan(database, {
      commandId: "command_apply_unknown_reason",
      planId: "plan_unknown_reason",
      recordedAt: "2026-08-16T19:00:01.000Z",
      requestDigest: "digest-apply-unknown-reason",
    });
    const nowMs = Date.parse("2026-08-16T19:01:00.000Z");
    // With CHECK ignored, a read that did not decode would roll the reason up.
    database.exec("PRAGMA ignore_check_constraints = ON");
    shadowTableWithLooseCopy(database, "integration_authorization_permits");
    database
      .prepare(
        `INSERT INTO temp.integration_authorization_permits(
          sequence, integration, authorization_revision, state, terminal_at_ms,
          terminal_reason
        ) VALUES (1, 'codex', 1, 'terminal', ?, 'unknown')`,
      )
      .run(
        nowMs - integrationAuthorizationStoragePolicy.terminalRetentionMs - 1,
      );
    expect(() =>
      issueCodexIntegrationPermit(database, {
        commandId: "command_issue_unknown_reason",
        fenceId: "fence_unknown_reason",
        ownerKind: "codex-probe",
        policy: policyV1,
        recordedAt: "2026-08-16T19:01:00.000Z",
        requestDigest: "digest-issue-unknown-reason",
        scopeCommandId: "scope_unknown_reason",
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of integration_authorization_permits (key sequence) is malformed.",
      }),
    );
    database.close();
  });

  it("refuses a revoking permit whose stored owner kind is unknown", () => {
    const database = databaseWithUnknownOwnerKindPermit(true);
    expect(() => listCodexRevokingPermitWork(database, "1")).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of integration_authorization_permits (key sequence) is malformed.",
      }),
    );
    database.close();
  });

  it("refuses an unsettled permit whose stored owner kind is unknown", () => {
    const database = databaseWithUnknownOwnerKindPermit(false);
    expect(() => listUnsettledPermits(database, "1")).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of integration_authorization_permits (key sequence) is malformed.",
      }),
    );
    database.close();
  });
});
