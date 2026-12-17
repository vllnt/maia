import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyCodexIntegrationAuthorization,
  beginCodexIntegrationRevocation,
  createCodexIntegrationPlan,
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  settleCodexIntegrationPermit,
  startCodexIntegrationPermit,
} from "../../../runtime/process/resource/integration-authorization/index.js";
import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../schema/index.js";

import { migrationOneHundredFiftyEightSql } from "./v158.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 158;
const now = "2026-12-17T10:00:00.000Z";
const sha = "a".repeat(64);

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertPlan = (database: DatabaseSync, createdAtMs: number) =>
  database
    .prepare(
      `INSERT INTO integration_authorization_plans(
        plan_id, integration, target_count, target_adapter, executable_path,
        executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, plan_json, plan_digest,
        plan_bytes, created_at, created_at_ms, expires_at, expires_at_ms
      ) VALUES ('plan_codex', 'codex', 1, 'codex', '/opt/vendor/bin/cli', ?,
        'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', '{}', ?, 2, ?, ?, ?, ?)`,
    )
    .run(sha, sha, now, createdAtMs, now, createdAtMs + 300_000);

const insertPermit = (database: DatabaseSync, issuedAtMs: number) => {
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        executable_path, executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
      ) VALUES (1, 'codex', 'active', 'plan_codex', ?, '/opt/vendor/bin/cli',
        ?, 'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', ?, ?)`,
    )
    .run(sha, sha, now, now);
  database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, scope_session_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms
      ) VALUES ('permit_codex', 'codex', 1, 'codex-probe', 'command_scope',
        NULL, ?, 'adapter-v1', 'sandbox-v1', 'vouch-v1', 'fence_scope',
        'issued', ?, ?, ?, ?)`,
    )
    .run(sha, now, issuedAtMs, now, issuedAtMs + 15_000);
};

const highWater = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT singleton, high_water_ms AS highWaterMs FROM integration_authorization_clock",
    )
    .all();

describe(`migration ${String(VERSION)} integration authorization clock`, () => {
  it("starts the high-water mark at the latest time any of its tables recorded", () => {
    using database = openAt(VERSION - 1);
    insertPlan(database, 1000);
    insertPermit(database, 5000);
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(highWater(database)).toEqual([
      { highWaterMs: Date.parse(now), singleton: 1 },
    ]);
    database.exec("DELETE FROM integration_authorization_clock");
    database.exec(
      "UPDATE integration_authorization_revisions SET created_at = '1970-01-01T00:00:02.000Z', updated_at = '1970-01-01T00:00:02.000Z'",
    );
    database.exec(
      migrationOneHundredFiftyEightSql.slice(
        migrationOneHundredFiftyEightSql.indexOf("INSERT"),
      ),
    );
    expect(highWater(database)).toEqual([{ highWaterMs: 5000, singleton: 1 }]);
  });

  it("starts an empty store at zero and keeps one row", () => {
    using database = openAt(VERSION);
    expect(highWater(database)).toEqual([{ highWaterMs: 0, singleton: 1 }]);
    const insert = database.prepare(
      "INSERT INTO integration_authorization_clock (singleton, high_water_ms) VALUES (?, ?)",
    );
    expect(() => insert.run(2, 0)).toThrow(/CHECK/u);
    expect(() =>
      database
        .prepare(
          "UPDATE integration_authorization_clock SET high_water_ms = -1",
        )
        .run(),
    ).toThrow(/CHECK/u);
  });

  it("seeds from revisions and command replays, so a revoking store settles cleanup_unknown after a step back", () => {
    using database = upgradedFrom(VERSION - 1, (store) => {
      const permitId = startLaunch(store);
      beginCodexIntegrationRevocation(store, {
        commandId: "command_remove",
        recordedAt: "2026-08-16T14:21:03.000Z",
        requestDigest: "digest-remove",
      });
      return permitId;
    });
    expect(highWater(database.store)).toEqual([
      { highWaterMs: Date.parse("2026-08-16T14:21:03.000Z"), singleton: 1 },
    ]);
    const settled = settleCodexIntegrationPermit(database.store, {
      commandId: "command_settle_unknown",
      permitId: database.permitId,
      reason: "cleanup_unknown",
      recordedAt: "2026-08-16T14:00:05.000Z",
      requestDigest: "digest-settle-unknown",
    });
    expect(settled.permit.terminalAt).toBe("2026-08-16T14:21:03.000Z");
  });

  it("keeps a permit that expired before the upgrade expired after a step back", () => {
    using database = upgradedFrom(VERSION - 1, (store) => {
      const permitId = dispatchLaunch(store);
      const expired = startPermit(store, permitId, "2026-08-16T14:21:30.000Z");
      expect(expired.permit.state).toBe("dispatching");
      return permitId;
    });
    expect(() =>
      startPermit(
        database.store,
        database.permitId,
        "2026-08-16T14:21:10.000Z",
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
  });
});

describe(`migration ${String(VERSION)} with a time after the year 9999`, () => {
  it("counts a v157 time before the year 0 as 0, not as the latest time", () => {
    using database = upgradedFrom(VERSION - 1, (store) => {
      const permitId = dispatchLaunch(store);
      store
        .prepare(
          `INSERT INTO integration_authorization_command_replays(
            command_id, method, request_digest, result_json, created_at
          ) VALUES ('command_settle_year_minus_1', 'integration.permit.settle',
            'digest-settle-year-minus-1', '{}', '-000001-01-01T00:00:00.000Z')`,
        )
        .run();
      return permitId;
    });
    expect(highWater(database.store)).toEqual([
      { highWaterMs: Date.parse("2026-08-16T14:21:02.100Z"), singleton: 1 },
    ]);
  });

  it("keeps an expiry a v157 store observed after the year 9999, at the latest time the store accepts", () => {
    using database = upgradedFrom(VERSION - 1, (store) => {
      const permitId = dispatchLaunch(store);
      store
        .prepare(
          `INSERT INTO integration_authorization_command_replays(
            command_id, method, request_digest, result_json, created_at
          ) VALUES ('command_start_year_10000', 'integration.permit.start',
            'digest-start-year-10000', '{}', '+010000-01-01T00:00:00.000Z')`,
        )
        .run();
      return permitId;
    });
    expect(highWater(database.store)).toEqual([
      { highWaterMs: Date.parse("9999-12-31T23:59:59.999Z"), singleton: 1 },
    ]);
    expect(() =>
      startPermit(
        database.store,
        database.permitId,
        "2026-08-16T14:21:10.000Z",
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
  });
});

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
} as const;

/** A Codex permit issued and dispatched 21 minutes ahead of a clock that later steps back. */
const dispatchLaunch = (store: DatabaseSync): string => {
  createCodexIntegrationPlan(store, {
    commandId: "command_plan",
    planId: "plan_upgrade",
    recordedAt: "2026-08-16T14:00:00.000Z",
    requestDigest: "digest-plan",
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: "/opt/vendor/bin/cli",
      executableSha256: sha,
      ownerKinds: ["codex-probe", "codex-session"],
    },
  });
  applyCodexIntegrationAuthorization(store, {
    commandId: "command_apply",
    planId: "plan_upgrade",
    policy,
    recordedAt: "2026-08-16T14:00:01.000Z",
    requestDigest: "digest-apply",
  });
  const issued = issueCodexIntegrationPermit(store, {
    commandId: "command_issue",
    fenceId: "fence_upgrade",
    ownerKind: "codex-session",
    policy,
    recordedAt: "2026-08-16T14:21:02.000Z",
    requestDigest: "digest-issue",
    scopeCommandId: "scope_upgrade",
  });
  dispatchCodexIntegrationPermit(store, {
    commandId: "command_dispatch",
    permitId: issued.permit.id,
    policy,
    recordedAt: "2026-08-16T14:21:02.100Z",
    requestDigest: "digest-dispatch",
    revision: "1",
  });
  return issued.permit.id;
};

const startPermit = (
  store: DatabaseSync,
  permitId: string,
  recordedAt: string,
) =>
  startCodexIntegrationPermit(store, {
    commandId: `command_start_${String(Date.parse(recordedAt))}`,
    permitId,
    policy,
    processTreeId: "tree_upgrade",
    recordedAt,
    requestDigest: `digest-start-${String(Date.parse(recordedAt))}`,
    revision: "1",
  });

const startLaunch = (store: DatabaseSync): string => {
  const permitId = dispatchLaunch(store);
  startPermit(store, permitId, "2026-08-16T14:21:02.200Z");
  return permitId;
};

/**
 * A store that `fill` wrote through the store at this version, then turned
 * back into the earlier schema (no clock table, no record of this
 * migration) and upgraded again.
 */
const upgradedFrom = (
  previous: number,
  fill: (store: DatabaseSync) => string,
): { readonly permitId: string; readonly store: DatabaseSync } & Disposable => {
  const store = openAt(previous);
  const previousTag = schemaTag(store);
  applyMigrations(store, VERSION, now);
  const permitId = fill(store);
  store.exec(`DROP TABLE integration_authorization_clock;
    DELETE FROM schema_migrations WHERE version = ${String(VERSION)};
    PRAGMA user_version = ${String(previous)};`);
  store
    .prepare("UPDATE storage_metadata SET value = ? WHERE key = 'schema_tag'")
    .run(previousTag);
  applyMigrations(store, VERSION, now);
  return {
    permitId,
    store,
    [Symbol.dispose]: () => {
      store.close();
    },
  };
};

const schemaTag = (store: DatabaseSync): string =>
  String(
    store
      .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
      .get()?.value,
  );
