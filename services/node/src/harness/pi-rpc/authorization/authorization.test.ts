import { createHash } from "node:crypto";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  makeMigratedTestDatabase,
  shadowTableWithLooseCopy,
} from "../../../testing/database.js";

import {
  applyPiRpcIntegrationAuthorization,
  beginPiRpcIntegrationRevocation,
  createPiRpcIntegrationPlan,
  dispatchPiRpcIntegrationPermit,
  issuePiRpcIntegrationPermit,
  listPiRpcUnsettledPermits,
  type PiRpcArtifactManifestEntry,
  type PiRpcIntegrationPlanTarget,
  readPiRpcIntegrationPlan,
  recoverPiRpcAuthorizationStorage,
  settlePiRpcIntegrationPermit,
  settlePiRpcIntegrationRevocation,
  showPiRpcIntegrationAuthorization,
  startPiRpcIntegrationPermit,
} from "./index.js";
import { readPiRpcManifestEntryRows } from "./records/index.js";
import {
  PI_RPC_MAX_TERMINAL_PERMITS,
  PI_RPC_PLAN_TTL_MS,
  PI_RPC_TERMINAL_RETENTION_MS,
} from "./records/index.js";

const databases: DatabaseSync[] = [];
const recordedAt = "2026-08-17T18:00:00.000Z";
const later = (milliseconds: number): string =>
  new Date(Date.parse(recordedAt) + milliseconds).toISOString();
const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makeDatabase = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(recordedAt);
  databases.push(database);
  return database;
};

const manifestEntries = (): readonly PiRpcArtifactManifestEntry[] => [
  {
    byteCount: 20,
    executable: false,
    ordinal: 0,
    relativePath: "dist/cli.js",
    sha256: digest("entry"),
  },
  {
    byteCount: 30,
    executable: false,
    ordinal: 1,
    relativePath: "package.json",
    sha256: digest("package"),
  },
];

const canonicalManifest = (entries: readonly PiRpcArtifactManifestEntry[]) =>
  JSON.stringify(
    entries.map((entry) => ({
      byteCount: entry.byteCount,
      executable: entry.executable,
      relativePath: entry.relativePath,
      sha256: entry.sha256,
    })),
  );

const target = (): PiRpcIntegrationPlanTarget => {
  const entries = manifestEntries();
  const canonical = canonicalManifest(entries);
  return {
    adapterVersion: "pi-rpc-v1",
    artifact: {
      closureSha256: digest(canonical),
      entries,
      entryIdentity: { device: 17, inode: 18, sizeBytes: 20 },
      entryPath: "/opt/pi/dist/cli.js",
      entrySha256: entries[0]?.sha256 ?? digest("entry"),
      excludedBinEntryCount: 8,
      fileCount: entries.length,
      interpreterArchitecture: "arm64",
      interpreterIdentity: { device: 19, inode: 20, sizeBytes: 1000 },
      interpreterPath: "/opt/node/bin/node",
      interpreterSha256: digest("node"),
      interpreterVersion: "24.24.0",
      manifestBytes: Buffer.byteLength(canonical),
      packageManifestSha256: entries[1]?.sha256 ?? digest("package"),
      packageName: "@earendil-works/pi-coding-agent",
      packageRootIdentity: { device: 17, inode: 16 },
      packageRootPath: "/opt/pi",
      packageVersion: "0.84.2",
      totalBytes: 50,
    },
    conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
    ownerKinds: ["pi-rpc-probe"],
    vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
  };
};

const makePlan = (database: DatabaseSync) =>
  createPiRpcIntegrationPlan(database, {
    commandId: "plan_command_01",
    planId: "plan_pi_rpc_01",
    recordedAt,
    requestDigest: digest("plan request"),
    target: target(),
  });

const policy = {
  adapterVersion: "pi-rpc-v1",
  conversationPolicyRevision: "adr-009-pi-rpc-conversation-v1",
  vouchPolicyRevision: "adr-009-pi-rpc-vouch-v1",
} as const;

const applyPlan = (database: DatabaseSync) =>
  applyPiRpcIntegrationAuthorization(database, {
    commandId: "apply_command_01",
    planId: "plan_pi_rpc_01",
    policy,
    recordedAt: later(1000),
    requestDigest: digest("apply request"),
  });

const permitIdentity = (
  plan: ReturnType<typeof makePlan>["plan"],
  authorization: ReturnType<typeof applyPlan>["authorization"],
) => ({
  authorizationRevision: authorization.revision,
  closureSha256: plan.target.artifact.closureSha256,
  entrySha256: plan.target.artifact.entrySha256,
  interpreterSha256: plan.target.artifact.interpreterSha256,
  policy,
});

/** Copies rows into a table of another database, column by column. */
const copyRows = (
  database: DatabaseSync,
  table: string,
  rows: readonly Record<string, SQLOutputValue>[],
): void => {
  rows.forEach((row) => {
    const columns = Object.keys(row);
    database
      .prepare(
        `INSERT INTO ${table}(${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(row));
  });
};

/** A row with some of its columns replaced. */
const withColumns = (
  row: Record<string, SQLOutputValue>,
  columns: readonly (readonly [string, SQLOutputValue])[],
): Record<string, SQLOutputValue> =>
  Object.fromEntries([...Object.entries(row), ...columns]);

/**
 * A version-159 database, upgraded to the latest schema, that holds the
 * plan and the active authorization a Node on the previous pin wrote. The
 * rows are the current writer's with the interpreter version and the plan
 * digest swapped, which is all that differs between the two releases.
 */
const openWithPreviousPinAuthorization = (
  version: "24.19.0" | "24.22.1" = "24.22.1",
): DatabaseSync => {
  const current = makeDatabase();
  makePlan(current);
  applyPlan(current);
  const rowsOf = (table: string) =>
    current.prepare(`SELECT * FROM ${table}`).all();
  const [plan] = rowsOf("pi_rpc_authorization_plans");
  if (plan === undefined) throw new Error("The plan was not stored.");
  const writtenJson = String(plan.plan_json);
  const planJson = writtenJson.replace(
    '"interpreterVersion":"24.24.0"',
    `"interpreterVersion":"${version}"`,
  );
  expect(planJson).not.toBe(writtenJson);
  const planDigest = digest(planJson);
  const previous = new DatabaseSync(":memory:");
  databases.push(previous);
  configureDatabase(previous);
  applyMigrations(previous, 159, recordedAt);
  copyRows(
    previous,
    "pi_rpc_artifact_manifests",
    rowsOf("pi_rpc_artifact_manifests"),
  );
  copyRows(
    previous,
    "pi_rpc_artifact_manifest_entries",
    rowsOf("pi_rpc_artifact_manifest_entries"),
  );
  copyRows(previous, "pi_rpc_authorization_plans", [
    withColumns(plan, [
      ["interpreter_version", version],
      ["plan_bytes", Buffer.byteLength(planJson)],
      ["plan_digest", planDigest],
      ["plan_json", planJson],
    ]),
  ]);
  copyRows(
    previous,
    "pi_rpc_authorization_revisions",
    rowsOf("pi_rpc_authorization_revisions").map((row) =>
      withColumns(row, [["plan_digest", planDigest]]),
    ),
  );
  applyMigrations(previous, LATEST_SCHEMA_VERSION, recordedAt);
  return previous;
};

const expectRuntimeCode = (operation: () => unknown, code: string): void => {
  try {
    operation();
  } catch (error) {
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error(`Expected ${code}`);
};

afterEach(() => {
  databases.splice(0).forEach((database) => {
    database.close();
  });
});

describe("Pi RPC authorization storage", () => {
  it("persists an immutable exact closure and replays the plan", () => {
    const database = makeDatabase();
    const created = makePlan(database);
    expect(created.delivery).toBe("new");
    expect(created.plan.target.artifact).toMatchObject({
      excludedBinEntryCount: 8,
      fileCount: 2,
      packageVersion: "0.84.2",
      totalBytes: 50,
    });
    expect(makePlan(database)).toMatchObject({
      delivery: "duplicate",
      plan: { planId: created.plan.planId },
    });
    expect(readPiRpcIntegrationPlan(database, created.plan.planId)).toEqual(
      created.plan,
    );
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS value FROM pi_rpc_artifact_manifest_entries",
        )
        .get(),
    ).toEqual({ value: 2 });
    expect(() =>
      database
        .prepare(
          `UPDATE pi_rpc_artifact_manifest_entries SET byte_count = 1
           WHERE closure_sha256 = ? AND ordinal = 0`,
        )
        .run(created.plan.target.artifact.closureSha256),
    ).toThrow(/immutable/u);
  });

  it("applies only a current unchanged policy and preserves replay", () => {
    const database = makeDatabase();
    makePlan(database);
    let verificationCount = 0;
    const input = {
      commandId: "apply_command_01",
      onNewResult: () => {
        verificationCount += 1;
      },
      planId: "plan_pi_rpc_01",
      policy,
      recordedAt: later(1000),
      requestDigest: digest("apply request"),
    } as const;
    const applied = applyPiRpcIntegrationAuthorization(database, input);
    expect(applied).toMatchObject({
      authorization: { revision: "1", state: "active" },
      delivery: "new",
    });
    expect(verificationCount).toBe(1);
    const replay = applyPiRpcIntegrationAuthorization(database, {
      ...input,
      onNewResult: () => {
        throw new Error("replay performed a new effect");
      },
    });
    expect(replay.delivery).toBe("duplicate");
    expect(verificationCount).toBe(1);
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      activeUnsettledPermits: 0,
      authorization: { state: "active" },
    });
  });

  it("issues one exact probe permit and fences every native transition", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const identity = {
      authorizationRevision: authorization.revision,
      closureSha256: plan.target.artifact.closureSha256,
      entrySha256: plan.target.artifact.entrySha256,
      interpreterSha256: plan.target.artifact.interpreterSha256,
      policy,
    } as const;
    const issued = issuePiRpcIntegrationPermit(database, {
      ...identity,
      commandId: "permit_issue_01",
      fenceId: "fence_pi_rpc_01",
      ownerKind: "pi-rpc-probe",
      permitId: "permit_pi_rpc_01",
      recordedAt: later(1100),
      requestDigest: digest("issue"),
      runtimeSessionId: "pi_rpc_probe_01",
      scopeCommandId: "runtime_probe_command_01",
    });
    expect(issued.permit.state).toBe("issued");
    const dispatched = dispatchPiRpcIntegrationPermit(database, {
      commandId: "permit_dispatch_01",
      permitId: issued.permit.id,
      recordedAt: later(1200),
      requestDigest: digest("dispatch"),
    });
    expect(dispatched.permit.state).toBe("dispatching");
    const started = startPiRpcIntegrationPermit(database, {
      commandId: "permit_start_01",
      identity,
      permitId: issued.permit.id,
      processTreeId: "tree_pi_rpc_01",
      recordedAt: later(1300),
      requestDigest: digest("start"),
    });
    expect(started.permit).toMatchObject({
      processTreeId: "tree_pi_rpc_01",
      state: "started",
    });
    const settled = settlePiRpcIntegrationPermit(database, {
      commandId: "permit_settle_01",
      permitId: issued.permit.id,
      reason: "completed",
      recordedAt: later(1400),
      requestDigest: digest("settle"),
    });
    expect(settled.permit).toMatchObject({
      state: "terminal",
      terminalReason: "completed",
    });
  });

  it("atomically fences authorization after cleanup_unknown and denies reuse", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const identity = permitIdentity(plan, authorization);
    const permits = ["first", "second"].map((suffix, index) => {
      const issued = issuePiRpcIntegrationPermit(database, {
        ...identity,
        commandId: `permit_cleanup_issue_${suffix}`,
        fenceId: `fence_cleanup_${suffix}`,
        ownerKind: "pi-rpc-probe",
        permitId: `permit_cleanup_${suffix}`,
        recordedAt: later(1100 + index),
        requestDigest: digest(`cleanup issue ${suffix}`),
        runtimeSessionId: `runtime_cleanup_${suffix}`,
        scopeCommandId: `scope_cleanup_${suffix}`,
      });
      dispatchPiRpcIntegrationPermit(database, {
        commandId: `permit_cleanup_dispatch_${suffix}`,
        permitId: issued.permit.id,
        recordedAt: later(1200 + index),
        requestDigest: digest(`cleanup dispatch ${suffix}`),
      });
      return issued.permit.id;
    });
    const firstInput = {
      commandId: "permit_cleanup_settle_first",
      permitId: permits[0] ?? "missing",
      reason: "cleanup_unknown" as const,
      recordedAt: later(1300),
      requestDigest: digest("cleanup settle first"),
    };
    const first = settlePiRpcIntegrationPermit(database, firstInput);
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      activeUnsettledPermits: 0,
      authorization: { state: "cleanup_unknown" },
      revokingUnsettledPermits: 1,
    });
    const second = settlePiRpcIntegrationPermit(database, {
      commandId: "permit_cleanup_settle_second",
      permitId: permits[1] ?? "missing",
      reason: "cleanup_unknown",
      recordedAt: later(1301),
      requestDigest: digest("cleanup settle second"),
    });

    expect(first.permit).toMatchObject({
      state: "terminal",
      terminalReason: "cleanup_unknown",
    });
    expect(second.permit).toMatchObject({
      state: "terminal",
      terminalReason: "cleanup_unknown",
    });
    expect(settlePiRpcIntegrationPermit(database, firstInput).delivery).toBe(
      "duplicate",
    );
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      activeUnsettledPermits: 0,
      authorization: { state: "cleanup_unknown" },
      revokingUnsettledPermits: 0,
    });
    expectRuntimeCode(
      () =>
        applyPiRpcIntegrationAuthorization(database, {
          commandId: "apply_after_cleanup_unknown",
          planId: plan.planId,
          policy,
          recordedAt: later(1400),
          requestDigest: digest("apply after cleanup unknown"),
        }),
      "storage_conflict",
    );
    expectRuntimeCode(
      () =>
        issuePiRpcIntegrationPermit(database, {
          ...identity,
          commandId: "permit_issue_after_cleanup_unknown",
          fenceId: "fence_after_cleanup_unknown",
          ownerKind: "pi-rpc-probe",
          permitId: "permit_after_cleanup_unknown",
          recordedAt: later(1400),
          requestDigest: digest("issue after cleanup unknown"),
          runtimeSessionId: "runtime_after_cleanup_unknown",
          scopeCommandId: "scope_after_cleanup_unknown",
        }),
      "storage_conflict",
    );
  });

  it("recovers issued, dispatching, and started permits without launch replay", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const identity = permitIdentity(plan, authorization);
    const permits = ["issued", "dispatching", "started"].map(
      (state, index) =>
        issuePiRpcIntegrationPermit(database, {
          ...identity,
          commandId: `permit_recovery_issue_${state}`,
          fenceId: `fence_recovery_${state}`,
          ownerKind: "pi-rpc-probe",
          permitId: `permit_recovery_${state}`,
          recordedAt: later(1100 + index),
          requestDigest: digest(`recovery issue ${state}`),
          runtimeSessionId: `runtime_recovery_${state}`,
          scopeCommandId: `scope_recovery_${state}`,
        }).permit,
    );
    dispatchPiRpcIntegrationPermit(database, {
      commandId: "permit_recovery_dispatch_dispatching",
      permitId: permits[1]?.id ?? "missing",
      recordedAt: later(1200),
      requestDigest: digest("recovery dispatch dispatching"),
    });
    dispatchPiRpcIntegrationPermit(database, {
      commandId: "permit_recovery_dispatch_started",
      permitId: permits[2]?.id ?? "missing",
      recordedAt: later(1201),
      requestDigest: digest("recovery dispatch started"),
    });
    startPiRpcIntegrationPermit(database, {
      commandId: "permit_recovery_start_started",
      identity,
      permitId: permits[2]?.id ?? "missing",
      processTreeId: "tree_recovery_started",
      recordedAt: later(1300),
      requestDigest: digest("recovery start started"),
    });

    recoverPiRpcAuthorizationStorage(database, later(1500));

    expect(
      database
        .prepare(
          `SELECT permit_id AS id, state, terminal_reason AS terminalReason
           FROM pi_rpc_authorization_permits
           WHERE permit_id LIKE 'permit_recovery_%'
           ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        id: "permit_recovery_issued",
        state: "terminal",
        terminalReason: "failed",
      },
      {
        id: "permit_recovery_dispatching",
        state: "terminal",
        terminalReason: "cleanup_unknown",
      },
      {
        id: "permit_recovery_started",
        state: "terminal",
        terminalReason: "cleanup_unknown",
      },
    ]);
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      activeUnsettledPermits: 0,
      authorization: { state: "cleanup_unknown" },
    });
    const replayCount = database
      .prepare(
        `SELECT COUNT(*) AS value
         FROM pi_rpc_authorization_command_replays`,
      )
      .get();
    recoverPiRpcAuthorizationStorage(database, later(1600));
    expect(
      database
        .prepare(
          `SELECT COUNT(*) AS value
           FROM pi_rpc_authorization_command_replays`,
        )
        .get(),
    ).toEqual(replayCount);
  });

  it("revokes only after all process permits are terminal", () => {
    const database = makeDatabase();
    makePlan(database);
    applyPlan(database);
    const revoking = beginPiRpcIntegrationRevocation(database, {
      commandId: "remove_command_01",
      recordedAt: later(2000),
      requestDigest: digest("remove"),
    });
    expect(revoking.authorization.state).toBe("revoking");
    const revoked = settlePiRpcIntegrationRevocation(database, {
      commandId: "remove_settle_01",
      outcome: "revoked",
      recordedAt: later(2100),
      requestDigest: digest("remove settle"),
    });
    expect(revoked).toMatchObject({
      authorization: { state: "revoked" },
      remainingUnsettledPermits: 0,
    });
  });

  it("rejects corrupted persisted manifest and plan identities", () => {
    const manifestDatabase = makeDatabase();
    const manifestPlan = makePlan(manifestDatabase).plan;
    manifestDatabase.exec(
      "DROP TRIGGER pi_rpc_artifact_manifests_immutable_update",
    );
    manifestDatabase
      .prepare(
        "UPDATE pi_rpc_artifact_manifests SET file_count = 3 WHERE closure_sha256 = ?",
      )
      .run(manifestPlan.target.artifact.closureSha256);
    expectRuntimeCode(
      () => readPiRpcIntegrationPlan(manifestDatabase, manifestPlan.planId),
      "storage_corrupt",
    );

    const planDatabase = makeDatabase();
    const plan = makePlan(planDatabase).plan;
    planDatabase.exec(
      "DROP TRIGGER pi_rpc_authorization_plans_immutable_update",
    );
    planDatabase
      .prepare(
        "UPDATE pi_rpc_authorization_plans SET plan_digest = ? WHERE plan_id = ?",
      )
      .run(digest("hostile replacement"), plan.planId);
    expectRuntimeCode(
      () => readPiRpcIntegrationPlan(planDatabase, plan.planId),
      "storage_corrupt",
    );
  });

  it("rejects replay conflicts and rolls back failed result verification", () => {
    const database = makeDatabase();
    makePlan(database);
    expectRuntimeCode(
      () =>
        createPiRpcIntegrationPlan(database, {
          commandId: "plan_command_01",
          planId: "plan_pi_rpc_01",
          recordedAt,
          requestDigest: digest("conflicting request"),
          target: target(),
        }),
      "storage_conflict",
    );
    expect(() =>
      applyPiRpcIntegrationAuthorization(database, {
        commandId: "apply_rollback_01",
        onNewResult: () => {
          throw new Error("verification failed");
        },
        planId: "plan_pi_rpc_01",
        policy,
        recordedAt: later(1000),
        requestDigest: digest("rollback apply"),
      }),
    ).toThrow("verification failed");
    expect(
      database
        .prepare("SELECT COUNT(*) AS value FROM pi_rpc_authorization_revisions")
        .get(),
    ).toEqual({ value: 0 });
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS value FROM pi_rpc_authorization_command_replays WHERE command_id = 'apply_rollback_01'",
        )
        .get(),
    ).toEqual({ value: 0 });
  });

  it("rejects expired plans and stale or expired permit identity", () => {
    const expiredDatabase = makeDatabase();
    makePlan(expiredDatabase);
    expectRuntimeCode(
      () =>
        applyPiRpcIntegrationAuthorization(expiredDatabase, {
          commandId: "apply_expired_01",
          planId: "plan_pi_rpc_01",
          policy,
          recordedAt: later(PI_RPC_PLAN_TTL_MS),
          requestDigest: digest("expired apply"),
        }),
      "storage_conflict",
    );

    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const identity = permitIdentity(plan, authorization);
    expectRuntimeCode(
      () =>
        issuePiRpcIntegrationPermit(database, {
          ...identity,
          commandId: "permit_stale_policy_01",
          fenceId: "fence_stale_policy_01",
          ownerKind: "pi-rpc-probe",
          permitId: "permit_stale_policy_01",
          policy: { ...policy, adapterVersion: "pi-rpc-v2" },
          recordedAt: later(1100),
          requestDigest: digest("stale policy issue"),
          runtimeSessionId: "runtime_stale_policy_01",
          scopeCommandId: "scope_stale_policy_01",
        }),
      "storage_conflict",
    );
    expectRuntimeCode(
      () =>
        issuePiRpcIntegrationPermit(database, {
          ...identity,
          closureSha256: digest("stale closure"),
          commandId: "permit_stale_01",
          fenceId: "fence_stale_01",
          ownerKind: "pi-rpc-probe",
          permitId: "permit_stale_01",
          recordedAt: later(1100),
          requestDigest: digest("stale issue"),
          runtimeSessionId: "runtime_stale_01",
          scopeCommandId: "scope_stale_01",
        }),
      "storage_conflict",
    );
    const issued = issuePiRpcIntegrationPermit(database, {
      ...identity,
      commandId: "permit_expiry_issue_01",
      fenceId: "fence_expiry_01",
      ownerKind: "pi-rpc-probe",
      permitId: "permit_expiry_01",
      recordedAt: later(1100),
      requestDigest: digest("expiry issue"),
      runtimeSessionId: "runtime_expiry_01",
      scopeCommandId: "scope_expiry_01",
    });
    expectRuntimeCode(
      () =>
        dispatchPiRpcIntegrationPermit(database, {
          commandId: "permit_expiry_dispatch_01",
          permitId: issued.permit.id,
          recordedAt: later(3100),
          requestDigest: digest("expired dispatch"),
        }),
      "storage_conflict",
    );
    expect(
      database
        .prepare(
          "SELECT state FROM pi_rpc_authorization_permits WHERE permit_id = ?",
        )
        .get(issued.permit.id),
    ).toEqual({ state: "issued" });
  });

  it("cannot finish revocation while a dispatching permit is unsettled", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const issued = issuePiRpcIntegrationPermit(database, {
      ...permitIdentity(plan, authorization),
      commandId: "permit_remove_issue_01",
      fenceId: "fence_remove_01",
      ownerKind: "pi-rpc-probe",
      permitId: "permit_remove_01",
      recordedAt: later(1100),
      requestDigest: digest("remove issue"),
      runtimeSessionId: "runtime_remove_01",
      scopeCommandId: "scope_remove_01",
    });
    dispatchPiRpcIntegrationPermit(database, {
      commandId: "permit_remove_dispatch_01",
      permitId: issued.permit.id,
      recordedAt: later(1200),
      requestDigest: digest("remove dispatch"),
    });
    beginPiRpcIntegrationRevocation(database, {
      commandId: "remove_unsettled_01",
      recordedAt: later(1300),
      requestDigest: digest("remove unsettled"),
    });
    expectRuntimeCode(
      () =>
        settlePiRpcIntegrationRevocation(database, {
          commandId: "remove_unsettled_settle_01",
          outcome: "revoked",
          recordedAt: later(1400),
          requestDigest: digest("remove unsettled settle"),
        }),
      "storage_conflict",
    );
    settlePiRpcIntegrationPermit(database, {
      commandId: "permit_remove_settle_01",
      permitId: issued.permit.id,
      reason: "revoked_before_start",
      recordedAt: later(1500),
      requestDigest: digest("permit remove settle"),
    });
    expect(
      settlePiRpcIntegrationRevocation(database, {
        commandId: "remove_finished_01",
        outcome: "revoked",
        recordedAt: later(1600),
        requestDigest: digest("remove finished"),
      }).authorization.state,
    ).toBe("revoked");
  });

  it("bounds terminal permit retention and rolls evictions up", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const nowMs = Date.parse(later(10_000));
    const insert = database.prepare(
      `INSERT INTO pi_rpc_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, runtime_session_id, interpreter_sha256,
        entry_sha256, closure_sha256, adapter_version,
        conversation_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms,
        terminal_at, terminal_at_ms, terminal_reason
      ) VALUES (?, 'pi-rpc', 1, 'pi-rpc-probe', ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'terminal', ?, ?, ?, ?, ?, ?, 'completed')`,
    );
    database.exec("BEGIN IMMEDIATE");
    Array.from({ length: PI_RPC_MAX_TERMINAL_PERMITS + 1 }, (_, index) => {
      const terminalMs = nowMs - index;
      const issuedMs = terminalMs - 1000;
      insert.run(
        `permit_terminal_${String(index)}`,
        `scope_terminal_${String(index)}`,
        `runtime_terminal_${String(index)}`,
        plan.target.artifact.interpreterSha256,
        plan.target.artifact.entrySha256,
        plan.target.artifact.closureSha256,
        policy.adapterVersion,
        policy.conversationPolicyRevision,
        policy.vouchPolicyRevision,
        `fence_terminal_${String(index)}`,
        new Date(issuedMs).toISOString(),
        issuedMs,
        new Date(issuedMs + 2000).toISOString(),
        issuedMs + 2000,
        new Date(terminalMs).toISOString(),
        terminalMs,
      );
    });
    const oldMs = nowMs - PI_RPC_TERMINAL_RETENTION_MS - 1;
    insert.run(
      "permit_terminal_old",
      "scope_terminal_old",
      "runtime_terminal_old",
      plan.target.artifact.interpreterSha256,
      plan.target.artifact.entrySha256,
      plan.target.artifact.closureSha256,
      policy.adapterVersion,
      policy.conversationPolicyRevision,
      policy.vouchPolicyRevision,
      "fence_terminal_old",
      new Date(oldMs - 1000).toISOString(),
      oldMs - 1000,
      new Date(oldMs + 1000).toISOString(),
      oldMs + 1000,
      new Date(oldMs).toISOString(),
      oldMs,
    );
    database.exec("COMMIT");
    issuePiRpcIntegrationPermit(database, {
      ...permitIdentity(plan, authorization),
      commandId: "permit_compaction_trigger_01",
      fenceId: "fence_compaction_trigger_01",
      ownerKind: "pi-rpc-probe",
      permitId: "permit_compaction_trigger_01",
      recordedAt: new Date(nowMs).toISOString(),
      requestDigest: digest("compaction trigger"),
      runtimeSessionId: "runtime_compaction_trigger_01",
      scopeCommandId: "scope_compaction_trigger_01",
    });
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS value FROM pi_rpc_authorization_permits WHERE state = 'terminal'",
        )
        .get(),
    ).toEqual({ value: PI_RPC_MAX_TERMINAL_PERMITS });
    expect(
      database
        .prepare(
          "SELECT SUM(count) AS value FROM pi_rpc_authorization_permit_rollups",
        )
        .get(),
    ).toEqual({ value: 2 });
    expect(
      database
        .prepare(
          "SELECT permit_id FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_terminal_old'",
        )
        .get(),
    ).toBeUndefined();
  });
  it("reads the previous Node pin's plan and authorization, and re-plans on the current one", () => {
    const database = openWithPreviousPinAuthorization();
    expect(
      readPiRpcIntegrationPlan(database, "plan_pi_rpc_01")?.target.artifact
        .interpreterVersion,
    ).toBe("24.22.1");
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.22.1" },
        planId: "plan_pi_rpc_01",
        state: "active",
      },
    });
    const replanned = createPiRpcIntegrationPlan(database, {
      commandId: "plan_command_02",
      planId: "plan_pi_rpc_02",
      recordedAt: later(2000),
      requestDigest: digest("replan request"),
      target: target(),
    });
    expect(replanned.plan.target.artifact.interpreterVersion).toBe("24.24.0");
    applyPiRpcIntegrationAuthorization(database, {
      commandId: "apply_command_02",
      planId: "plan_pi_rpc_02",
      policy,
      recordedAt: later(3000),
      requestDigest: digest("reapply request"),
    });
    expect(showPiRpcIntegrationAuthorization(database)).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.24.0" },
        planId: "plan_pi_rpc_02",
        state: "active",
      },
    });
  });

  it("reads a plan stored on Node.js 24.19.0", () => {
    const database = openWithPreviousPinAuthorization("24.19.0");
    expect(
      readPiRpcIntegrationPlan(database, "plan_pi_rpc_01")?.target.artifact
        .interpreterVersion,
    ).toBe("24.19.0");
  });

  it("refuses to apply an unexpired plan stored on the previous Node pin", () => {
    const database = openWithPreviousPinAuthorization();
    expect(() =>
      applyPiRpcIntegrationAuthorization(database, {
        commandId: "apply_command_02",
        planId: "plan_pi_rpc_01",
        policy,
        recordedAt: later(1500),
        requestDigest: digest("apply previous pin"),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message:
          "The Pi RPC integration plan names another Node.js version; plan again.",
      }),
    );
  });

  it("refuses an aged terminal permit with an unknown reason instead of rolling it up", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    const authorization = applyPlan(database).authorization;
    const nowMs = Date.parse(later(10_000));
    // With CHECK ignored, a read that did not decode would roll the reason up.
    database.exec("PRAGMA ignore_check_constraints = ON");
    shadowTableWithLooseCopy(database, "pi_rpc_authorization_permits");
    database
      .prepare(
        `INSERT INTO temp.pi_rpc_authorization_permits(
          sequence, authorization_revision, state, terminal_at_ms,
          terminal_reason
        ) VALUES (1, 1, 'terminal', ?, 'unknown')`,
      )
      .run(nowMs - PI_RPC_TERMINAL_RETENTION_MS - 1);
    expect(() =>
      issuePiRpcIntegrationPermit(database, {
        ...permitIdentity(plan, authorization),
        commandId: "permit_unknown_reason_01",
        fenceId: "fence_unknown_reason_01",
        ownerKind: "pi-rpc-probe",
        permitId: "permit_unknown_reason_01",
        recordedAt: new Date(nowMs).toISOString(),
        requestDigest: digest("unknown reason"),
        runtimeSessionId: "runtime_unknown_reason_01",
        scopeCommandId: "scope_unknown_reason_01",
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of pi_rpc_authorization_permits (key sequence) is malformed.",
      }),
    );
  });

  it("revokes and removes an authorization the previous Node pin applied", () => {
    const database = openWithPreviousPinAuthorization();
    expect(
      beginPiRpcIntegrationRevocation(database, {
        commandId: "remove_command_01",
        recordedAt: later(2000),
        requestDigest: digest("remove"),
      }).authorization,
    ).toMatchObject({
      artifact: { interpreterVersion: "24.22.1" },
      state: "revoking",
    });
    expect(
      settlePiRpcIntegrationRevocation(database, {
        commandId: "remove_settle_01",
        outcome: "revoked",
        recordedAt: later(2100),
        requestDigest: digest("remove settle"),
      }),
    ).toMatchObject({
      authorization: {
        artifact: { interpreterVersion: "24.22.1" },
        state: "revoked",
      },
      remainingUnsettledPermits: 0,
    });
  });

  it("refuses an unsettled permit row without a permit id", () => {
    const database = makeDatabase();
    makePlan(database);
    const authorization = applyPlan(database).authorization;
    shadowTableWithLooseCopy(database, "pi_rpc_authorization_permits");
    database.exec(
      `INSERT INTO temp.pi_rpc_authorization_permits(
        sequence, authorization_revision, state
      ) VALUES (1, 1, 'issued')`,
    );
    expect(() =>
      listPiRpcUnsettledPermits(database, authorization.revision),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of pi_rpc_authorization_permits (key sequence) is malformed.",
      }),
    );
  });

  it("reads a manifest entry without a path as corrupt storage", () => {
    const database = makeDatabase();
    const plan = makePlan(database).plan;
    shadowTableWithLooseCopy(database, "pi_rpc_artifact_manifest_entries");
    database.exec(
      "UPDATE temp.pi_rpc_artifact_manifest_entries SET relative_path = NULL WHERE ordinal = 0",
    );
    expectRuntimeCode(
      () =>
        readPiRpcManifestEntryRows(
          database,
          plan.target.artifact.closureSha256,
        ),
      "storage_corrupt",
    );
  });
});
