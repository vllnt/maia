import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";
const sha = "a".repeat(64);
const digest = "b".repeat(64);

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database
    .prepare(
      `INSERT INTO integration_authorization_plans(
        plan_id, integration, target_count, target_adapter, executable_path,
        executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, plan_json, plan_digest,
        plan_bytes, created_at, created_at_ms, expires_at, expires_at_ms
      ) VALUES ('plan_a', 'codex', 1, 'codex', '/opt/vendor/bin/cli', ?,
        'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', '{}', ?, 2, ?, 1000, ?,
        301000)`,
    )
    .run(sha, digest, now, now);
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        executable_path, executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
      ) VALUES (1, 'codex', 'active', 'plan_a', ?, '/opt/vendor/bin/cli', ?,
        'adapter-v1', '[]', 'sandbox-v1', 'vouch-v1', ?, ?)`,
    )
    .run(digest, sha, now, now);
  return database;
};

const insertPermit = (
  database: DatabaseSync,
  id: string,
  state: "dispatching" | "started",
) =>
  database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms,
        dispatching_at, dispatching_at_ms, started_at, started_at_ms,
        process_tree_id
      ) SELECT ?1, 'codex', 1, 'codex-probe', 'command_scope', ?2,
        'adapter-v1', 'sandbox-v1', 'vouch-v1', 'fence_scope', ?3, ?4, 2000,
        ?4, 4000, ?4, 2100,
        CASE WHEN ?3 = 'started' THEN ?4 END,
        CASE WHEN ?3 = 'started' THEN 2200 END,
        CASE WHEN ?3 = 'started' THEN 'tree_1' END`,
    )
    .run(id, sha, state, now);

const containment = (database: DatabaseSync, id: string): unknown =>
  database
    .prepare(
      "SELECT containment_json AS value FROM integration_authorization_permits WHERE permit_id = ?",
    )
    .get(id)?.value;

describe("migration 57: where a started launch's process tree lives", () => {
  it("leaves permits started before it without a record", () => {
    const database = openAt(56);
    insertPermit(database, "permit_before", "started");
    applyMigrations(database, 57, now);
    expect(containment(database, "permit_before")).toBeNull();
  });

  it("admits a bounded JSON object only on a permit with a process tree", () => {
    const database = openAt(57);
    insertPermit(database, "permit_started", "started");
    insertPermit(database, "permit_dispatching", "dispatching");
    const record = (id: string, value: string) =>
      database
        .prepare(
          "UPDATE integration_authorization_permits SET containment_json = ? WHERE permit_id = ?",
        )
        .run(value, id);
    record(
      "permit_started",
      '{"kind":"darwin_process_group","processGroupId":4242}',
    );
    expect(containment(database, "permit_started")).toBe(
      '{"kind":"darwin_process_group","processGroupId":4242}',
    );
    expect(() =>
      record("permit_dispatching", '{"kind":"darwin_process_group"}'),
    ).toThrow(/CHECK constraint failed/u);
    expect(() => record("permit_started", "[1]")).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => record("permit_started", "not json")).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() =>
      record("permit_started", `{"path":"/${"a".repeat(4400)}"}`),
    ).toThrow(/CHECK constraint failed/u);
  });
});
