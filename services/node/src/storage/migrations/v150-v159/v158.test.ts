import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../schema/index.js";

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
  it("starts the high-water mark at the latest time the store recorded", () => {
    using database = openAt(VERSION - 1);
    insertPlan(database, 1000);
    insertPermit(database, 5000);
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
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
});
