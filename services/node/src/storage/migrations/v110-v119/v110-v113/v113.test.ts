import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { integrationAuthorizationStoragePolicy } from "../../../../runtime/process/resource/integration-authorization/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 113;
const now = "2026-11-27T10:00:00.000Z";
const sha = "a".repeat(64);
const digest = "b".repeat(64);
const PER_KIND =
  integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerOwnerKind;
const TOTAL =
  integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerAuthorization;
const SATURATED = /integration authorization permit saturation/u;
const TRIGGER = "integration_authorization_permit_unsettled_limit_insert";

const migrated = (version: number): DatabaseSync => {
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

/** The states the bound counts: a permit that is not settled. */
const UNSETTLED = ["issued", "dispatching", "started"] as const;
type Unsettled = (typeof UNSETTLED)[number];

type Permit = {
  readonly id: string;
  /** Absent stores SQL NULL. */
  readonly ownerKind?: string;
  readonly state?: "terminal" | Unsettled;
};

/** A row as the store writes it in that state: the table's CHECK admits no other shape. */
const insertPermit = (database: DatabaseSync, permit: Permit) => {
  const state = permit.state ?? "issued";
  const dispatched = state === "dispatching" || state === "started";
  return database
    .prepare(
      `INSERT INTO integration_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, executable_sha256, adapter_version,
        sandbox_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms,
        dispatching_at, dispatching_at_ms,
        started_at, started_at_ms, process_tree_id,
        terminal_at, terminal_at_ms, terminal_reason
      ) VALUES (?, 'codex', 1, ${permit.ownerKind === undefined ? "NULL" : "?"},
        'command_scope', ?, 'adapter-v1', 'sandbox-v1', 'vouch-v1',
        'fence_scope', ?, ?, 2000, ?, 17000,
        ${dispatched ? `'${now}', 2500` : "NULL, NULL"},
        ${state === "started" ? `'${now}', 3000, 'tree_scope'` : "NULL, NULL, NULL"},
        ${state === "terminal" ? `'${now}', 3000, 'completed'` : "NULL, NULL, NULL"})`,
    )
    .run(
      permit.id,
      ...(permit.ownerKind === undefined ? [] : [permit.ownerKind]),
      sha,
      state,
      now,
      now,
    );
};

const insertMany = (
  database: DatabaseSync,
  count: number,
  permit: { readonly ownerKind: string; readonly state?: Unsettled },
) =>
  Array.from({ length: count }, (_, index) =>
    insertPermit(database, {
      ...permit,
      id: `permit_${permit.ownerKind}_${String(index)}`,
    }),
  );

const PERMIT_ROWS =
  "SELECT sequence, permit_id AS id, owner_kind AS kind, state FROM integration_authorization_permits ORDER BY sequence";

const unsettled = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT owner_kind AS kind, COUNT(*) AS n FROM integration_authorization_permits WHERE state != 'terminal' GROUP BY owner_kind ORDER BY owner_kind",
    )
    .all();

const triggerSql = (database: DatabaseSync): string =>
  String(
    database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
      )
      .get(TRIGGER)?.sql,
  );

describe(`migration ${String(VERSION)} (permit bound per owner kind, D-372)`, () => {
  it("upgrades a store that already holds eight running Sessions' permits, keeps them, and admits a probe beside them", () => {
    const database = migrated(VERSION - 1);
    insertMany(database, PER_KIND, {
      ownerKind: "codex-session",
      state: "started",
    });
    const before = database.prepare(PERMIT_ROWS).all();
    // The defect: eight running Sessions left no permit for a read's probe.
    expect(() =>
      insertPermit(database, { id: "probe_early", ownerKind: "codex-probe" }),
    ).toThrow(SATURATED);

    applyMigrations(database, VERSION, now);

    expect(database.prepare(PERMIT_ROWS).all()).toEqual(before);
    insertPermit(database, { id: "probe_beside", ownerKind: "codex-probe" });
    expect(() =>
      insertPermit(database, {
        id: "session_ninth",
        ownerKind: "codex-session",
      }),
    ).toThrow(SATURATED);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
    database.close();
  });

  // A running Session's permit is `started` and a launching one `dispatching`:
  // a bound that counted `issued` rows alone would bound nothing.
  it.each(UNSETTLED)(
    "bounds each owner kind at the store's own number while its permits are %s, and the two together at its total",
    (state) => {
      const database = migrated(VERSION);
      insertMany(database, PER_KIND, { ownerKind: "codex-probe", state });
      expect(() =>
        insertPermit(database, {
          id: "probe_ninth",
          ownerKind: "codex-probe",
          state,
        }),
      ).toThrow(SATURATED);
      insertMany(database, PER_KIND, { ownerKind: "codex-session", state });
      expect(() =>
        insertPermit(database, {
          id: "session_ninth",
          ownerKind: "codex-session",
          state,
        }),
      ).toThrow(SATURATED);
      expect(unsettled(database)).toEqual([
        { kind: "codex-probe", n: PER_KIND },
        { kind: "codex-session", n: PER_KIND },
      ]);
      // The trigger's two numbers are the store's two constants, not a third copy.
      expect(triggerSql(database)).toContain(`) >= ${String(PER_KIND)}\n`);
      expect(triggerSql(database)).toContain(`) >= ${String(TOTAL)}\n`);
      expect(TOTAL).toBe(2 * PER_KIND);
      database.close();
    },
  );

  it("aborts an unknown or missing owner kind, and counts no settled permit", () => {
    const database = migrated(VERSION);
    expect(() =>
      insertPermit(database, { id: "kind_unknown", ownerKind: "codex-other" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() => insertPermit(database, { id: "kind_missing" })).toThrow(
      /NOT NULL constraint failed/u,
    );
    insertMany(database, PER_KIND, { ownerKind: "codex-probe" });
    insertPermit(database, {
      id: "probe_settled",
      ownerKind: "codex-probe",
      state: "terminal",
    });
    expect(unsettled(database)).toEqual([{ kind: "codex-probe", n: PER_KIND }]);
    database.close();
  });

  it("changes nothing when it is applied again", () => {
    const database = migrated(VERSION);
    insertMany(database, 2, { ownerKind: "codex-session" });
    const rows = database.prepare(PERMIT_ROWS).all();
    const trigger = triggerSql(database);
    applyMigrations(database, VERSION, now);
    expect(database.prepare(PERMIT_ROWS).all()).toEqual(rows);
    expect(triggerSql(database)).toBe(trigger);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE tbl_name = 'integration_authorization_permits' AND type = 'trigger'",
        )
        .get(),
    ).toEqual({ n: 1 });
    database.close();
  });
});
