import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const now = "2026-11-29T12:00:00.000Z";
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

/** One coherent authority: plan, active revision, one issued permit and a rollup. */
const seedAuthority = (
  database: DatabaseSync,
  input: {
    readonly integration: string;
    readonly ownerKind: string;
    readonly revision: number;
  },
): void => {
  const { integration, ownerKind, revision } = input;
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
    .run(
      `plan_${integration}`,
      integration,
      integration,
      sha,
      digest,
      now,
      now,
    );
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        executable_path, executable_sha256, adapter_version, owner_kinds_json,
        sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
      ) VALUES (?, ?, 'active', ?, ?, '/opt/vendor/bin/cli', ?, 'adapter-v1',
        '[]', 'sandbox-v1', 'vouch-v1', ?, ?)`,
    )
    .run(revision, integration, `plan_${integration}`, digest, sha, now, now);
  insertPermit(database, {
    id: `permit_${integration}`,
    integration,
    ownerKind,
    revision,
  });
  database
    .prepare(
      `INSERT INTO integration_authorization_permit_rollups(
        integration, authorization_revision, terminal_reason, count
      ) VALUES (?, ?, 'completed', 1)`,
    )
    .run(integration, revision);
};

const insertPermit = (
  database: DatabaseSync,
  permit: {
    readonly expiresAtMs?: number;
    readonly id: string;
    readonly integration: string;
    readonly ownerKind: string;
    readonly revision: number;
  },
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, scope_session_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms
      ) VALUES (?, ?, ?, ?, 'command_scope', 'session_scope', ?, 'adapter-v1',
        'sandbox-v1', 'vouch-v1', 'fence_scope', 'issued', ?, 2000, ?, ?)`,
    )
    .run(
      permit.id,
      permit.integration,
      permit.revision,
      permit.ownerKind,
      sha,
      now,
      now,
      permit.expiresAtMs ?? 17_000,
    );
};

const insertReplay = (database: DatabaseSync, method: string): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_command_replays(
        command_id, method, request_digest, result_json, created_at
      ) VALUES (?, ?, 'digest_replay', '{"kept":true}', ?)`,
    )
    .run(`command_${method}`, method, now);
};

const normalized = (sql: unknown): string =>
  String(sql).replaceAll('"', "").replaceAll(/\s+/gu, " ");

const snapshot = (database: DatabaseSync) => ({
  columns: tables.map((table) =>
    database.prepare(`SELECT * FROM pragma_table_xinfo('${table}')`).all(),
  ),
  foreignKeys: tables.map((table) =>
    database.prepare(`SELECT * FROM pragma_foreign_key_list('${table}')`).all(),
  ),
  rows: tables.map((table) =>
    database.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all(),
  ),
  schemaObjects: database
    .prepare(
      `SELECT type, name, tbl_name AS tableName, sql FROM sqlite_schema
       WHERE type IN ('index', 'trigger')
         AND tbl_name LIKE 'integration_authorization_%'
       ORDER BY name`,
    )
    .all()
    .map((row) => ({ ...row, sql: normalized(row.sql) })),
  sequences: database
    .prepare(
      `SELECT name, seq FROM sqlite_sequence
       WHERE name LIKE 'integration_authorization_%' ORDER BY name`,
    )
    .all(),
});

describe("migration 117 Pi RPC executor integrations", () => {
  it("rebuilds the tables without changing rows, sequences, columns or schema objects", () => {
    const database = openAt(116);
    seedAuthority(database, {
      integration: "codex",
      ownerKind: "codex-session",
      revision: 3,
    });
    seedAuthority(database, {
      integration: "claude-code",
      ownerKind: "claude-code-session",
      revision: 4,
    });
    insertReplay(database, "integration.apply.codex");
    const before = snapshot(database);

    applyMigrations(database, 117, now);

    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(117);
    expect(readSchemaTag(database)).toBe("maia.node-storage/v117");
    expect(snapshot(database)).toEqual(before);
    expect(before.sequences).toEqual([
      { name: "integration_authorization_permits", seq: 2 },
      { name: "integration_authorization_revisions", seq: 4 },
    ]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => {
      database.exec(
        "UPDATE integration_authorization_plans SET plan_bytes = 3",
      );
    }).toThrow(/immutable/u);
    database.close();
  });

  it("admits maia-agent and pi, each with its own Session owner kind and replay methods", () => {
    const database = openAt(117);
    seedAuthority(database, {
      integration: "maia-agent",
      ownerKind: "maia-agent-session",
      revision: 1,
    });
    seedAuthority(database, {
      integration: "pi",
      ownerKind: "pi-session",
      revision: 2,
    });
    ["maia-agent", "pi"].forEach((integration) => {
      ["apply", "plan", "remove", "remove.settle"].forEach((verb) => {
        insertReplay(database, `integration.${verb}.${integration}`);
      });
    });

    expect(
      database
        .prepare(
          "SELECT integration, owner_kind AS ownerKind FROM integration_authorization_permits ORDER BY 1",
        )
        .all(),
    ).toEqual([
      { integration: "maia-agent", ownerKind: "maia-agent-session" },
      { integration: "pi", ownerKind: "pi-session" },
    ]);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS value FROM integration_authorization_command_replays",
        )
        .get(),
    ).toEqual({ value: 8 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.close();
  });

  it("refuses a borrowed or unknown owner kind, an unknown integration and a long permit window", () => {
    const database = openAt(117);
    seedAuthority(database, {
      integration: "maia-agent",
      ownerKind: "maia-agent-session",
      revision: 1,
    });
    const permit = (ownerKind: string, expiresAtMs?: number) => () => {
      insertPermit(database, {
        id: `permit_${ownerKind}_${String(expiresAtMs)}`,
        integration: "maia-agent",
        ownerKind,
        revision: 1,
        ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
      });
    };
    [
      permit("codex-session"),
      permit("pi-session"),
      permit("pi-rpc-session"),
      permit("maia-agent-worker"),
      permit("maia-agent-session", 17_001),
      () => {
        seedAuthority(database, {
          integration: "unknown-vendor",
          ownerKind: "maia-agent-session",
          revision: 9,
        });
      },
      () => {
        insertReplay(database, "integration.plan.pi-rpc");
      },
    ].forEach((write) => {
      expect(write).toThrow(/CHECK constraint failed/u);
    });
    database.close();
  });
});
