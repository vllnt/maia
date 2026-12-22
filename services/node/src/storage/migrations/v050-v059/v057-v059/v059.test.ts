import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const recordedAt = "2026-10-22T01:00:00.000Z";
const closureSha256 = "a".repeat(64);
const manifestSha256 = "b".repeat(64);
const interpreterSha256 = "c".repeat(64);
const entrySha256 = "d".repeat(64);
const planDigest = "e".repeat(64);

const chainTables = [
  "pi_rpc_authorization_plans",
  "pi_rpc_authorization_revisions",
  "pi_rpc_authorization_permits",
  "pi_rpc_authorization_permit_rollups",
  "pi_rpc_authorization_command_replays",
] as const;

const insertPlan = (
  database: DatabaseSync,
  planId: string,
  interpreterVersion: string,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_plans(
        plan_id, integration, target_adapter, interpreter_path,
        interpreter_device, interpreter_inode, interpreter_size_bytes,
        interpreter_sha256, interpreter_architecture, interpreter_version,
        entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
        package_root_path, package_root_device, package_root_inode,
        closure_sha256, adapter_version, owner_kinds_json,
        conversation_policy_revision, vouch_policy_revision, plan_json,
        plan_digest, plan_bytes, created_at, created_at_ms, expires_at,
        expires_at_ms
      ) VALUES (
        ?, 'pi-rpc', 'pi-rpc', '/opt/node', 1, 3, 10, '${interpreterSha256}',
        'arm64', ?, '/opt/pi/cli.js', 1, 4, 10, '${entrySha256}', '/opt/pi', 1,
        2, '${closureSha256}', '1.0.0', '["pi-rpc-probe"]', 'conversation-v1',
        'vouch-v1', '{}', '${planDigest}', 2, '${recordedAt}', 1000,
        '2026-10-22T01:05:00.000Z', 301000
      )`,
    )
    .run(planId, interpreterVersion);
};

const seedVersionFiftyEight = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO pi_rpc_artifact_manifests(
      closure_sha256, package_root_path, package_root_device,
      package_root_inode, package_name, package_version,
      package_manifest_sha256, excluded_bin_entry_count, file_count,
      total_bytes, manifest_bytes, created_at
    ) VALUES (
      '${closureSha256}', '/opt/pi', 1, 2, '@mariozechner/pi-coding-agent',
      '0.84.2', '${manifestSha256}', 0, 1, 1, 1, '${recordedAt}'
    );
  `);
  insertPlan(database, "plan_one", "24.19.0");
  database.exec(`
    INSERT INTO pi_rpc_authorization_revisions(
      authorization_revision, integration, state, plan_id, plan_digest,
      interpreter_path, interpreter_device, interpreter_inode,
      interpreter_size_bytes, interpreter_sha256, interpreter_architecture,
      entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
      package_root_path, package_root_device, package_root_inode,
      closure_sha256, adapter_version, owner_kinds_json,
      conversation_policy_revision, vouch_policy_revision, created_at,
      updated_at
    ) VALUES (
      5, 'pi-rpc', 'active', 'plan_one', '${planDigest}', '/opt/node', 1, 3,
      10, '${interpreterSha256}', 'arm64', '/opt/pi/cli.js', 1, 4, 10,
      '${entrySha256}', '/opt/pi', 1, 2, '${closureSha256}', '1.0.0',
      '["pi-rpc-probe"]', 'conversation-v1', 'vouch-v1', '${recordedAt}',
      '${recordedAt}'
    );

    INSERT INTO pi_rpc_authorization_permit_rollups(
      authorization_revision, terminal_reason, count
    ) VALUES (5, 'completed', 2);

    INSERT INTO pi_rpc_authorization_command_replays(
      command_id, method, request_digest, result_json, created_at
    ) VALUES (
      'command_plan', 'integration.plan.pi-rpc', 'digest_plan', '{}',
      '${recordedAt}'
    );
  `);
  const insertPermit = database.prepare(`
    INSERT INTO pi_rpc_authorization_permits(
      sequence, permit_id, integration, authorization_revision, owner_kind,
      scope_command_id, runtime_session_id, interpreter_sha256, entry_sha256,
      closure_sha256, adapter_version, conversation_policy_revision,
      vouch_policy_revision, fence_id, state, issued_at, issued_at_ms,
      expires_at, expires_at_ms, terminal_at, terminal_at_ms, terminal_reason
    ) VALUES (
      ?, ?, 'pi-rpc', 5, 'pi-rpc-probe', ?, ?, '${interpreterSha256}',
      '${entrySha256}', '${closureSha256}', '1.0.0', 'conversation-v1',
      'vouch-v1', ?, 'terminal', '${recordedAt}', 1000,
      '2026-10-22T01:00:02.000Z', 3000, '2026-10-22T01:00:01.000Z',
      2000, 'completed'
    )
  `);
  insertPermit.run(11, "permit_probe", "scope_a", "runtime_a", "fence_a");
  insertPermit.run(29, "permit_deleted", "scope_b", "runtime_b", "fence_b");
  database
    .prepare(
      "DELETE FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_deleted'",
    )
    .run();
};

const openAtFiftyEight = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 58, recordedAt);
  seedVersionFiftyEight(database);
  return database;
};

const rowsOf = (database: DatabaseSync, table: string): unknown[] =>
  database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();

const sequenceOf = (database: DatabaseSync, table: string): unknown =>
  database.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(table)
    ?.seq;

const tableDefinition = (database: DatabaseSync, table: string): string =>
  String(
    database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table)?.sql,
  )
    .replaceAll('"', "")
    .replaceAll(/\s+/gu, " ");

const schemaObjects = (database: DatabaseSync): unknown[] =>
  database
    .prepare(
      `SELECT type, name, tbl_name FROM sqlite_master
       WHERE tbl_name LIKE 'pi_rpc%' ORDER BY type, name`,
    )
    .all();

describe("migration 59: Pi RPC interpreter version", () => {
  it("keeps every stored row and the AUTOINCREMENT high-water marks", () => {
    const database = openAtFiftyEight();
    const before = chainTables.map((table) => rowsOf(database, table));
    expect(before.every((rows) => rows.length > 0)).toBe(true);
    const sequences = [
      sequenceOf(database, "pi_rpc_authorization_revisions"),
      sequenceOf(database, "pi_rpc_authorization_permits"),
    ];
    expect(sequences).toStrictEqual([5, 29]);

    applyMigrations(database, 59, recordedAt);

    expect(chainTables.map((table) => rowsOf(database, table))).toStrictEqual(
      before,
    );
    expect([
      sequenceOf(database, "pi_rpc_authorization_revisions"),
      sequenceOf(database, "pi_rpc_authorization_permits"),
    ]).toStrictEqual(sequences);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toStrictEqual(
      [],
    );
    expect(
      database
        .prepare("SELECT 1 FROM sqlite_master WHERE name LIKE '%_v59'")
        .get(),
    ).toBeUndefined();
    expect(
      database
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE name LIKE 'migration_fifty%'",
        )
        .get(),
    ).toBeUndefined();
  });

  it("changes the interpreter CHECK of the plan table and nothing else", () => {
    const database = openAtFiftyEight();
    const objectsBefore = schemaObjects(database);
    const definitionsBefore = chainTables.map((table) =>
      tableDefinition(database, table),
    );
    const columnsBefore = chainTables.map((table) =>
      database.prepare(`PRAGMA table_info(${table})`).all(),
    );

    applyMigrations(database, 59, recordedAt);

    expect(schemaObjects(database)).toStrictEqual(objectsBefore);
    expect(
      chainTables.map((table) =>
        database.prepare(`PRAGMA table_info(${table})`).all(),
      ),
    ).toStrictEqual(columnsBefore);
    const expected = definitionsBefore.map((definition) =>
      definition.replace(
        "CHECK (interpreter_version = '24.19.0')",
        "CHECK (interpreter_version IN ('24.19.0', '24.22.1'))",
      ),
    );
    expect(
      chainTables.map((table) => tableDefinition(database, table)),
    ).toStrictEqual(expected);
  });

  it("admits the pinned interpreter and refuses any other version", () => {
    const database = openAtFiftyEight();
    applyMigrations(database, 59, recordedAt);
    insertPlan(database, "plan_pinned", "24.22.1");
    expect(() => {
      insertPlan(database, "plan_other", "24.20.0");
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      insertPlan(database, "plan_blank", "");
    }).toThrow(/CHECK constraint failed/u);
  });

  it("keeps plans immutable and revisions bound to a stored plan", () => {
    const database = openAtFiftyEight();
    applyMigrations(database, 59, recordedAt);
    expect(() =>
      database
        .prepare(
          "UPDATE pi_rpc_authorization_plans SET plan_bytes = 3 WHERE plan_id = 'plan_one'",
        )
        .run(),
    ).toThrow(/immutable/u);
    expect(() =>
      database
        .prepare(
          "DELETE FROM pi_rpc_authorization_plans WHERE plan_id = 'plan_one'",
        )
        .run(),
    ).toThrow(/immutable/u);
    expect(() =>
      database
        .prepare(
          "UPDATE pi_rpc_authorization_revisions SET plan_id = 'plan_missing' WHERE authorization_revision = 5",
        )
        .run(),
    ).toThrow(/FOREIGN KEY constraint failed/u);
  });

  it("continues the permit sequence after the highest value ever issued", () => {
    const database = openAtFiftyEight();
    applyMigrations(database, 59, recordedAt);
    database
      .prepare(
        `INSERT INTO pi_rpc_authorization_permits(
          permit_id, integration, authorization_revision, owner_kind,
          scope_command_id, runtime_session_id, interpreter_sha256,
          entry_sha256, closure_sha256, adapter_version,
          conversation_policy_revision, vouch_policy_revision, fence_id, state,
          issued_at, issued_at_ms, expires_at, expires_at_ms
        ) VALUES (
          'permit_next', 'pi-rpc', 5, 'pi-rpc-probe', 'scope_c', 'runtime_c',
          '${interpreterSha256}', '${entrySha256}', '${closureSha256}',
          '1.0.0', 'conversation-v1', 'vouch-v1', 'fence_c', 'issued',
          '${recordedAt}', 1000, '2026-10-22T01:00:02.000Z', 3000
        )`,
      )
      .run();
    expect(
      database
        .prepare(
          "SELECT sequence FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_next'",
        )
        .get()?.sequence,
    ).toBe(30);
  });
});
