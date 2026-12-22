import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";
const sha = "a".repeat(64);
const digest = "b".repeat(64);

const seedAuthority = (database: DatabaseSync): void => {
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
};

const insertPermit = (
  database: DatabaseSync,
  permit: { readonly id: string; readonly window: number },
) =>
  database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms
      ) VALUES (?, 'codex', 1, 'codex-probe', 'command_scope', ?, 'adapter-v1',
        'sandbox-v1', 'vouch-v1', 'fence_scope', 'issued', ?, 2000, ?, ?)`,
    )
    .run(permit.id, sha, now, now, 2000 + permit.window);

const columns = (database: DatabaseSync, table: string): readonly string[] =>
  database
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((row) => String(row.name));

describe("migration 56: runtime failure details and a wider permit window", () => {
  it("keeps permits and their sequence, and admits a start window up to 15 seconds", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 55, now);
    seedAuthority(database);
    insertPermit(database, { id: "permit_old", window: 2000 });
    expect(() => {
      insertPermit(database, { id: "permit_wide_early", window: 15_000 });
    }).toThrow(/CHECK constraint failed/u);

    applyMigrations(database, 56, now);
    insertPermit(database, { id: "permit_wide", window: 15_000 });

    expect(
      database
        .prepare(
          "SELECT sequence, permit_id AS id FROM integration_authorization_permits ORDER BY sequence",
        )
        .all(),
    ).toEqual([
      { id: "permit_old", sequence: 1 },
      { id: "permit_wide", sequence: 2 },
    ]);
    expect(() => {
      insertPermit(database, { id: "permit_too_wide", window: 15_001 });
    }).toThrow(/CHECK constraint failed/u);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE tbl_name = 'integration_authorization_permits' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name",
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      "integration_authorization_permit_unsettled_limit_insert",
      "integration_authorization_permits_terminal_retention",
      "integration_authorization_permits_unsettled",
    ]);
    database.close();
  });

  it("adds bounded failure code and message columns to activations and turns", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 56, now);

    expect(
      ["session_runtime_activations", "session_turns"].map((table) =>
        columns(database, table).filter((name) => name.startsWith("failure_")),
      ),
    ).toEqual([
      ["failure_reason", "failure_code", "failure_message"],
      ["failure_reason", "failure_code", "failure_message"],
    ]);
    database.close();
  });
});
