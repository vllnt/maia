import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const now = "2026-09-17T12:00:00.000Z";
const fixture = (test: (database: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    yield* Effect.sync(() => {
      configureDatabase(db);
      applyMigrations(db, 34, now);
      test(db);
    });
  }).pipe(Effect.scoped);
const project = (db: DatabaseSync, id: string) =>
  db
    .prepare(
      "INSERT INTO projects(project_id, name, revision, created_at, updated_at) VALUES (?, 'Existing Project', 7, ?, ?)",
    )
    .run(id, now, now);
const rows = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT * FROM ${table}`).all();

it.effect(
  "empty v34 upgrades to v35 with no default container, verifies checksums and reopens idempotently",
  () =>
    fixture((db) => {
      applyMigrations(db, 35, now);
      expect(readPragmaNumber(db, "PRAGMA user_version")).toBe(35);
      expect(readSchemaTag(db)).toBe("maia.node-storage/v35");
      expect(rows(db, "containers")).toEqual([]);
      const before = rows(db, "schema_migrations");
      applyMigrations(db, 35, now);
      expect(rows(db, "schema_migrations")).toEqual(before);
      db.exec(
        "UPDATE schema_migrations SET checksum = 'changed' WHERE version = 35",
      );
      expect(() => {
        applyMigrations(db, 35, now);
      }).toThrow("migration history");
    }),
);

it.effect(
  "v34 graph, Git identities, and exact receipt/event JSON survive additive backfill",
  () =>
    fixture((db) => {
      project(db, "project_old");
      project(db, "project_second");
      db.exec(`
    INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
      VALUES ('workspace_old', 'project_old', 'main', 'local-main', 'ready', 1, '${now}', '${now}');
    INSERT INTO repositories(repository_id, project_id, name, location_id, root_path, root_path_key,
      root_device, root_inode, git_common_directory, git_common_directory_key, git_common_device, git_common_inode,
      vcs, revision, created_at, updated_at)
      VALUES ('repository_old', 'project_old', 'Repository', 'location_old', '/preserved', '/preserved', '123', '456',
        '/preserved/.git', '/preserved/.git', '123', '789', 'git', 1, '${now}', '${now}');
    INSERT INTO workspace_checkouts(checkout_id, workspace_id, repository_id, role, location_id, path, path_key,
      checkout_mode, branch, base_revision, head_revision, dirty, ownership_kind, cleanup_policy, creation_receipt_id,
      state, revision, created_at, updated_at)
      VALUES ('checkout_old', 'workspace_old', 'repository_old', 'primary', 'location_old', '/preserved', '/preserved',
        'canonical', 'main', 'abc', 'abc', 0, 'canonical', 'never', NULL, 'ready', 1, '${now}', '${now}');
    INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
      VALUES ('session_old', 'workspace_old', 1, 'pi', 'pi-rpc', 'idle', 1, '${now}', '${now}');
    INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
      VALUES ('command_old', 'receipt_old', 'session.create', '${"a".repeat(64)}', '{ "preserved" : [1, 2] }', 1, '${now}', 'actor_local_user', 'session', 'session_old');
    INSERT INTO domain_events(aggregate_type, aggregate_id, aggregate_sequence, event_type, payload_json, recorded_at, command_id)
      VALUES ('session', 'session_old', 1, 'session.created', '{ "old" : true }', '${now}', 'command_old');
    INSERT INTO aggregate_revisions VALUES ('project', 'project_old', 7), ('session', 'session_old', 1);
  `);
      const tables = [
        "repositories",
        "workspaces",
        "workspace_checkouts",
        "sessions",
        "command_receipts",
        "domain_events",
      ];
      const before = tables.map((table) => rows(db, table));
      const projects = db
        .prepare(
          "SELECT sequence, project_id, name, revision, created_at, updated_at FROM projects",
        )
        .all();
      applyMigrations(db, 35, now);
      expect(tables.map((table) => rows(db, table))).toEqual(before);
      expect(
        db
          .prepare(
            "SELECT sequence, project_id, name, revision, created_at, updated_at FROM projects",
          )
          .all(),
      ).toEqual(projects);
      expect(rows(db, "containers")).toHaveLength(2);
      expect(
        db
          .prepare(
            "SELECT container_id AS containerId, name, revision FROM containers ORDER BY sequence",
          )
          .all(),
      ).toEqual([
        {
          containerId: "container_old",
          name: "Existing Project",
          revision: 1,
        },
        {
          containerId: "container_second",
          name: "Existing Project",
          revision: 1,
        },
      ]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(() => project(db, "project_missing_container")).toThrow();
      expect(() => {
        db.exec(
          "UPDATE projects SET container_id = 'container_missing' WHERE project_id = 'project_old'",
        );
      }).toThrow();
      expect(() => {
        db.exec("DELETE FROM containers WHERE container_id = 'container_old'");
      }).toThrow();
      expect(() => {
        db.exec(
          "UPDATE containers SET container_id = 'container_other' WHERE container_id = 'container_old'",
        );
      }).toThrow();
    }),
);

["bad_id", "project_", "project_bad.dot", "project_" + "a".repeat(119)].forEach(
  (id) => {
    it.effect(
      `malformed historical identity ${id.slice(0, 32)} rolls all v35 DDL back`,
      () =>
        fixture((db) => {
          project(db, id);
          const before = rows(db, "projects");
          expect(() => {
            applyMigrations(db, 35, now);
          }).toThrow();
          expect(readPragmaNumber(db, "PRAGMA user_version")).toBe(34);
          expect(readSchemaTag(db)).toBe("maia.node-storage/v34");
          expect(rows(db, "projects")).toEqual(before);
          expect(
            db
              .prepare(
                "SELECT name FROM sqlite_schema WHERE name IN ('containers', 'container_previews')",
              )
              .all(),
          ).toEqual([]);
          expect(rows(db, "schema_migrations")).toHaveLength(34);
        }),
    );
  },
);
