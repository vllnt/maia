import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
} from "../../schema/index.js";

const VERSION = 158;
const recordedAt = "2026-12-18T01:00:00.000Z";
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
        'x64', ?, '/opt/pi/cli.js', 1, 4, 10, '${entrySha256}', '/opt/pi', 1,
        2, '${closureSha256}', '1.0.0', '["pi-rpc-probe"]', 'conversation-v1',
        'vouch-v1', '{"node":"' || ? || '"}', '${planDigest}', 2,
        '${recordedAt}', 1000, '2026-12-18T01:05:00.000Z', 301000
      )`,
    )
    .run(planId, interpreterVersion, interpreterVersion);
};

/** A version-157 database whose Pi RPC chain holds a plan of each earlier pin. */
const openAtOneHundredFiftySeven = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, VERSION - 1, recordedAt);
  database.exec(`
    INSERT INTO pi_rpc_artifact_manifests(
      closure_sha256, package_root_path, package_root_device,
      package_root_inode, package_name, package_version,
      package_manifest_sha256, excluded_bin_entry_count, file_count,
      total_bytes, manifest_bytes, created_at
    ) VALUES (
      '${closureSha256}', '/opt/pi', 1, 2, '@earendil-works/pi-coding-agent',
      '0.90.0', '${manifestSha256}', 0, 1, 1, 1, '${recordedAt}'
    );
  `);
  insertPlan(database, "plan_october", "24.19.0");
  insertPlan(database, "plan_november", "24.22.1");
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
      7, 'pi-rpc', 'active', 'plan_november', '${planDigest}', '/opt/node',
      1, 3, 10, '${interpreterSha256}', 'x64', '/opt/pi/cli.js', 1, 4, 10,
      '${entrySha256}', '/opt/pi', 1, 2, '${closureSha256}', '1.0.0',
      '["pi-rpc-probe"]', 'conversation-v1', 'vouch-v1', '${recordedAt}',
      '${recordedAt}'
    );

    INSERT INTO pi_rpc_authorization_permit_rollups(
      authorization_revision, terminal_reason, count
    ) VALUES (7, 'completed', 3);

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
      ?, ?, 'pi-rpc', 7, 'pi-rpc-probe', ?, ?, '${interpreterSha256}',
      '${entrySha256}', '${closureSha256}', '1.0.0', 'conversation-v1',
      'vouch-v1', ?, 'terminal', '${recordedAt}', 1000,
      '2026-12-18T01:00:02.000Z', 3000, '2026-12-18T01:00:01.000Z',
      2000, 'completed'
    )
  `);
  insertPermit.run(13, "permit_probe", "scope_a", "runtime_a", "fence_a");
  insertPermit.run(41, "permit_deleted", "scope_b", "runtime_b", "fence_b");
  database
    .prepare(
      "DELETE FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_deleted'",
    )
    .run();
  return database;
};

const rowsOf = (database: DatabaseSync, table: string): unknown[] =>
  database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();

/** Every stored value as SQLite's own byte encoding, so a changed type or byte shows. */
const bytesOf = (database: DatabaseSync, table: string): unknown[] => {
  const columns = database
    .prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)
    .all()
    .map((row) => String(row.name));
  return database
    .prepare(
      `SELECT ${columns.map((name) => `quote(${name})`).join(" || '|' || ")} AS bytes
       FROM ${table} ORDER BY 1`,
    )
    .all();
};

const sequencesOf = (database: DatabaseSync): unknown[] =>
  database
    .prepare(
      `SELECT name, seq FROM sqlite_sequence
       WHERE name LIKE 'pi_rpc_authorization%' ORDER BY name`,
    )
    .all()
    .map((row) => ({ ...row }));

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

const appliedVersions = (database: DatabaseSync): unknown[] =>
  database
    .prepare(
      "SELECT version, name FROM schema_migrations WHERE version >= ? ORDER BY version",
    )
    .all(VERSION - 1)
    .map((row) => ({ ...row }));

describe("migration 158: Pi RPC interpreter 24.24.0", () => {
  it("keeps every stored row, byte for byte, and the AUTOINCREMENT high-water marks", () => {
    const database = openAtOneHundredFiftySeven();
    const rows = chainTables.map((table) => rowsOf(database, table));
    const bytes = chainTables.map((table) => bytesOf(database, table));
    expect(rows.every((tableRows) => tableRows.length > 0)).toBe(true);
    const sequences = sequencesOf(database);
    expect(sequences).toStrictEqual([
      { name: "pi_rpc_authorization_permits", seq: 41 },
      { name: "pi_rpc_authorization_revisions", seq: 7 },
    ]);

    applyMigrations(database, VERSION, recordedAt);

    expect(chainTables.map((table) => rowsOf(database, table))).toStrictEqual(
      rows,
    );
    expect(chainTables.map((table) => bytesOf(database, table))).toStrictEqual(
      bytes,
    );
    expect(
      database
        .prepare(
          "SELECT interpreter_version FROM pi_rpc_authorization_plans ORDER BY plan_id",
        )
        .all()
        .map((row) => row.interpreter_version),
    ).toStrictEqual(["24.22.1", "24.19.0"]);
    expect(sequencesOf(database)).toStrictEqual(sequences);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toStrictEqual(
      [],
    );
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE '%_v158' OR name LIKE 'migration_one_hundred%'",
        )
        .all(),
    ).toStrictEqual([]);
  });

  it("widens the interpreter CHECK of the plan table and changes nothing else", () => {
    const database = openAtOneHundredFiftySeven();
    const objectsBefore = schemaObjects(database);
    const definitionsBefore = chainTables.map((table) =>
      tableDefinition(database, table),
    );
    const columnsBefore = chainTables.map((table) =>
      database.prepare(`PRAGMA table_info(${table})`).all(),
    );

    applyMigrations(database, VERSION, recordedAt);

    expect(schemaObjects(database)).toStrictEqual(objectsBefore);
    expect(
      chainTables.map((table) =>
        database.prepare(`PRAGMA table_info(${table})`).all(),
      ),
    ).toStrictEqual(columnsBefore);
    expect(
      chainTables.map((table) => tableDefinition(database, table)),
    ).toStrictEqual(
      definitionsBefore.map((definition) =>
        definition.replace(
          "CHECK (interpreter_version IN ('24.19.0', '24.22.1'))",
          "CHECK (interpreter_version IN ('24.19.0', '24.22.1', '24.24.0'))",
        ),
      ),
    );
  });

  it("admits a 24.24.0 plan and still refuses any version outside the list", () => {
    const before = openAtOneHundredFiftySeven();
    expect(() => {
      insertPlan(before, "plan_early", "24.24.0");
    }).toThrow(/CHECK constraint failed/u);

    const database = openAtOneHundredFiftySeven();
    applyMigrations(database, VERSION, recordedAt);
    insertPlan(database, "plan_december", "24.24.0");
    ["24.23.0", "24.24.1", "v24.24.0", ""].forEach((version) => {
      expect(() => {
        insertPlan(database, `plan_${version}`, version);
      }).toThrow(/CHECK constraint failed/u);
    });
  });

  it("runs once: a second run changes nothing and records no second row", () => {
    const database = openAtOneHundredFiftySeven();
    applyMigrations(database, VERSION, recordedAt);
    const rows = chainTables.map((table) => bytesOf(database, table));
    const objects = schemaObjects(database);

    applyMigrations(database, VERSION, "2026-12-18T02:00:00.000Z");

    expect(chainTables.map((table) => bytesOf(database, table))).toStrictEqual(
      rows,
    );
    expect(schemaObjects(database)).toStrictEqual(objects);
    expect(appliedVersions(database)).toStrictEqual([
      { name: "worktree-live-identity", version: VERSION - 1 },
      { name: "pi-rpc-interpreter-24-24-0", version: VERSION },
    ]);
  });

  it("rolls back whole when the batch fails after it, leaving version 157 intact", () => {
    const database = openAtOneHundredFiftySeven();
    const rows = chainTables.map((table) => bytesOf(database, table));
    const definitions = chainTables.map((table) =>
      tableDefinition(database, table),
    );
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === VERSION) throw new Error("v158 injected fault");
        },
        appliedAt: recordedAt,
        database,
        targetVersion: VERSION,
      });
    }).toThrow("v158 injected fault");
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION - 1,
    );
    expect(chainTables.map((table) => bytesOf(database, table))).toStrictEqual(
      rows,
    );
    expect(
      chainTables.map((table) => tableDefinition(database, table)),
    ).toStrictEqual(definitions);
  });

  it("continues the permit sequence after the highest value ever issued", () => {
    const database = openAtOneHundredFiftySeven();
    applyMigrations(database, VERSION, recordedAt);
    database
      .prepare(
        `INSERT INTO pi_rpc_authorization_permits(
          permit_id, integration, authorization_revision, owner_kind,
          scope_command_id, runtime_session_id, interpreter_sha256,
          entry_sha256, closure_sha256, adapter_version,
          conversation_policy_revision, vouch_policy_revision, fence_id, state,
          issued_at, issued_at_ms, expires_at, expires_at_ms
        ) VALUES (
          'permit_next', 'pi-rpc', 7, 'pi-rpc-probe', 'scope_c', 'runtime_c',
          '${interpreterSha256}', '${entrySha256}', '${closureSha256}',
          '1.0.0', 'conversation-v1', 'vouch-v1', 'fence_c', 'issued',
          '${recordedAt}', 1000, '2026-12-18T01:00:02.000Z', 3000
        )`,
      )
      .run();
    expect(
      database
        .prepare(
          "SELECT sequence FROM pi_rpc_authorization_permits WHERE permit_id = 'permit_next'",
        )
        .get()?.sequence,
    ).toBe(42);
  });
});
