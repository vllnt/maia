import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const now = "2026-09-29T12:00:00.000Z";
const sha = "a".repeat(64);
const digest = "b".repeat(64);
const tables = [
  "integration_authorization_plans",
  "integration_authorization_revisions",
  "integration_authorization_permits",
  "integration_authorization_permit_rollups",
  "integration_authorization_command_replays",
] as const;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertPlan = (
  database: DatabaseSync,
  plan: {
    readonly adapter: string;
    readonly id: string;
    readonly integration: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_plans(
        plan_id, integration, target_count, target_adapter, executable_path,
        executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, plan_json, plan_digest,
        plan_bytes, created_at, created_at_ms, expires_at, expires_at_ms
      ) VALUES (?, ?, 1, ?, '/opt/vendor/bin/cli', ?, 'adapter-v1', '[]',
        'sandbox-v1', 'vouch-v1', '{}', ?, 2, ?, 1000, ?, 301000)`,
    )
    .run(plan.id, plan.integration, plan.adapter, sha, digest, now, now);
};

const insertRevision = (
  database: DatabaseSync,
  revision: {
    readonly integration: string;
    readonly number: number;
    readonly planId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        executable_path, executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
      ) VALUES (?, ?, 'active', ?, ?, '/opt/vendor/bin/cli', ?, 'adapter-v1',
        '[]', 'sandbox-v1', 'vouch-v1', ?, ?)`,
    )
    .run(
      revision.number,
      revision.integration,
      revision.planId,
      digest,
      sha,
      now,
      now,
    );
};

const insertPermit = (
  database: DatabaseSync,
  permit: {
    readonly id: string;
    readonly integration: string;
    readonly ownerKind: string;
    readonly revision: number;
    readonly sequence: number;
  },
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        sequence, permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, scope_session_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms
      ) VALUES (?, ?, ?, ?, ?, 'command_scope', 'session_scope', ?, 'adapter-v1',
        'sandbox-v1', 'vouch-v1', 'fence_scope', 'issued', ?, 2000, ?, 4000)`,
    )
    .run(
      permit.sequence,
      permit.id,
      permit.integration,
      permit.revision,
      permit.ownerKind,
      sha,
      now,
      now,
    );
};

const insertReplay = (
  database: DatabaseSync,
  replay: { readonly commandId: string; readonly method: string },
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_command_replays(
        command_id, method, request_digest, result_json, created_at
      ) VALUES (?, ?, 'digest_replay', '{"kept":true}', ?)`,
    )
    .run(replay.commandId, replay.method, now);
};

const seedCodexAuthority = (database: DatabaseSync): void => {
  insertPlan(database, {
    adapter: "codex",
    id: "plan_a",
    integration: "codex",
  });
  insertRevision(database, {
    integration: "codex",
    number: 7,
    planId: "plan_a",
  });
  database.exec(
    "DELETE FROM integration_authorization_revisions WHERE authorization_revision = 7",
  );
  insertRevision(database, {
    integration: "codex",
    number: 1,
    planId: "plan_a",
  });
  database.exec("BEGIN");
  database.exec(`
    UPDATE integration_authorization_revisions
    SET state = 'replaced', replaced_by_revision = 2 WHERE authorization_revision = 1;
  `);
  insertRevision(database, {
    integration: "codex",
    number: 2,
    planId: "plan_a",
  });
  database.exec("COMMIT");
};

const seedCodexPermits = (database: DatabaseSync): void => {
  insertPermit(database, {
    id: "permit_a",
    integration: "codex",
    ownerKind: "codex-session",
    revision: 2,
    sequence: 5,
  });
  insertPermit(database, {
    id: "permit_gone",
    integration: "codex",
    ownerKind: "codex-probe",
    revision: 2,
    sequence: 12,
  });
  database.exec(`
    DELETE FROM integration_authorization_permits WHERE permit_id = 'permit_gone';
    INSERT INTO integration_authorization_permit_rollups(
      integration, authorization_revision, terminal_reason, count
    ) VALUES ('codex', 1, 'expired', 3);
  `);
  insertReplay(database, {
    commandId: "command_apply_a",
    method: "integration.apply.codex",
  });
};

const snapshot = (database: DatabaseSync) => ({
  columns: tables.map((table) =>
    database.prepare(`SELECT * FROM pragma_table_info('${table}')`).all(),
  ),
  rows: tables.map((table) =>
    database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all(),
  ),
  schemaObjects: database
    .prepare(
      `SELECT type, name, tbl_name AS tableName FROM sqlite_schema
       WHERE type IN ('index', 'trigger')
         AND tbl_name LIKE 'integration_authorization_%'
       ORDER BY name`,
    )
    .all(),
  sequences: database
    .prepare(
      `SELECT name, seq FROM sqlite_sequence
       WHERE name LIKE 'integration_authorization_%' ORDER BY name`,
    )
    .all(),
});

const seedClaudeCodeAuthority = (database: DatabaseSync): void => {
  insertPlan(database, {
    adapter: "claude-code",
    id: "plan_claude",
    integration: "claude-code",
  });
  insertRevision(database, {
    integration: "claude-code",
    number: 8,
    planId: "plan_claude",
  });
  insertPermit(database, {
    id: "permit_claude",
    integration: "claude-code",
    ownerKind: "claude-code-session",
    revision: 8,
    sequence: 13,
  });
  database.exec(`
    INSERT INTO integration_authorization_permit_rollups(
      integration, authorization_revision, terminal_reason, count
    ) VALUES ('claude-code', 8, 'completed', 1);
  `);
  [
    "integration.apply.claude-code",
    "integration.plan.claude-code",
    "integration.remove.claude-code",
    "integration.remove.settle.claude-code",
  ].forEach((method) => {
    insertReplay(database, { commandId: `command_${method}`, method });
  });
};

const count = (database: DatabaseSync, table: string, integration: string) =>
  database
    .prepare(`SELECT COUNT(*) AS value FROM ${table} WHERE integration = ?`)
    .get(integration);

describe("migration 40 vendor integration authorizations", () => {
  it("rebuilds the tables without changing Codex rows, sequences, or schema objects", () => {
    const database = openAt(39);
    seedCodexAuthority(database);
    seedCodexPermits(database);
    const before = snapshot(database);

    applyMigrations(database, 40, now);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(40);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v40");
    expect(snapshot(database)).toEqual(before);
    expect(before.sequences).toEqual([
      { name: "integration_authorization_permits", seq: 12 },
      { name: "integration_authorization_revisions", seq: 7 },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => {
      database.exec(
        "UPDATE integration_authorization_plans SET plan_bytes = 3",
      );
    }).toThrow(/immutable/u);
    database.close();
  });

  it("accepts coherent Claude Code rows beside Codex rows", () => {
    const database = openAt(40);
    seedCodexAuthority(database);
    seedClaudeCodeAuthority(database);

    expect(
      tables.slice(0, 4).map((table) => count(database, table, "claude-code")),
    ).toEqual([{ value: 1 }, { value: 1 }, { value: 1 }, { value: 1 }]);
    expect(
      database
        .prepare(
          `SELECT COUNT(*) AS value FROM integration_authorization_command_replays
           WHERE method LIKE '%.claude-code'`,
        )
        .get(),
    ).toEqual({ value: 4 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("rejects adapter, owner-kind, integration, and replay-method mismatches", () => {
    const database = openAt(40);
    seedCodexAuthority(database);
    seedClaudeCodeAuthority(database);
    const rejected = [
      () => {
        insertPlan(database, {
          adapter: "codex",
          id: "plan_mixed",
          integration: "claude-code",
        });
      },
      () => {
        insertPlan(database, {
          adapter: "cursor",
          id: "plan_cursor",
          integration: "cursor",
        });
      },
      () => {
        insertPermit(database, {
          id: "permit_claude_as_codex",
          integration: "claude-code",
          ownerKind: "codex-session",
          revision: 8,
          sequence: 20,
        });
      },
      () => {
        insertPermit(database, {
          id: "permit_codex_as_claude",
          integration: "codex",
          ownerKind: "claude-code-session",
          revision: 2,
          sequence: 21,
        });
      },
      () => {
        insertReplay(database, {
          commandId: "command_unknown_vendor",
          method: "integration.plan.cursor",
        });
      },
    ];
    rejected.forEach((insert) => {
      expect(insert).toThrow(/CHECK constraint failed/u);
    });
    database.close();
  });

  it("rolls back an interrupted rebuild and keeps version 39 intact", () => {
    const database = openAt(39);
    seedCodexAuthority(database);
    seedCodexPermits(database);
    const before = snapshot(database);

    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 40) throw new Error("v40 migration interrupted");
        },
        appliedAt: now,
        database,
        targetVersion: 40,
      });
    }).toThrow(/v40 migration interrupted/u);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(39);
    expect(snapshot(database)).toEqual(before);
    expect(() => {
      insertPlan(database, {
        adapter: "claude-code",
        id: "plan_claude_early",
        integration: "claude-code",
      });
    }).toThrow(/CHECK constraint failed/u);
    database.close();
  });
});
