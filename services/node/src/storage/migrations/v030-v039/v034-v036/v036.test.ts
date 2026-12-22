import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  readSchemaTag,
} from "../../../schema/index.js";

const now = "2026-09-17T12:00:00.000Z";
const fixture = (test: (db: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (database) =>
        Effect.sync(() => {
          database.close();
        }),
    );
    yield* Effect.sync(() => {
      configureDatabase(db);
      applyMigrations(db, 35, now);
      test(db);
    });
  }).pipe(Effect.scoped);
const rows = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT * FROM ${table}`).all();

it.effect(
  "v36 adds only empty proof storage and preserves v35 history and payload bytes",
  () =>
    fixture((db) => {
      db.exec(`INSERT INTO containers(container_id, name, revision, created_at, updated_at) VALUES ('container_old', 'Old', 1, '${now}', '${now}');
    INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id) VALUES ('project_old', 'Old', 1, '${now}', '${now}', 'container_old');
    INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
    VALUES ('command_old', 'receipt_old', 'project.register', '${"a".repeat(64)}', '{ "unchanged" : true }', 1, '${now}', 'actor_local_user', 'project', 'project_old');
    INSERT INTO domain_events(aggregate_type, aggregate_id, aggregate_sequence, event_type, payload_json, recorded_at, command_id)
    VALUES ('project', 'project_old', 1, 'project.registered', '{ "old" : true }', '${now}', 'command_old');`);
      const tables = [
        "containers",
        "projects",
        "repositories",
        "workspaces",
        "sessions",
        "command_receipts",
        "domain_events",
        "aggregate_revisions",
        "container_previews",
      ];
      const before = tables.map((table) => rows(db, table));
      const history = rows(db, "schema_migrations");
      applyMigrations(db, 36, now);
      expect(tables.map((table) => rows(db, table))).toEqual(before);
      expect(rows(db, "schema_migrations").slice(0, 35)).toEqual(history);
      expect(rows(db, "project_metadata_previews")).toEqual([]);
      expect(readSchemaTag(db)).toBe("maia.node-storage/v36");
      applyMigrations(db, 36, now);
      expect(rows(db, "schema_migrations")).toHaveLength(36);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      db.exec(
        "UPDATE schema_migrations SET checksum = 'changed' WHERE version = 36",
      );
      expect(() => {
        applyMigrations(db, 36, now);
      }).toThrow("migration history");
    }),
);

it.effect(
  "v36 failure rolls back proof DDL and history without modifying v35",
  () =>
    fixture((db) => {
      const history = rows(db, "schema_migrations");
      expect(() => {
        migrationInternals.applyMigrationBatch({
          afterMigration: () => {
            throw new Error("fixture interruption");
          },
          appliedAt: now,
          database: db,
          targetVersion: 36,
        });
      }).toThrow("fixture interruption");
      expect(readPragmaNumber(db, "PRAGMA user_version")).toBe(35);
      expect(rows(db, "schema_migrations")).toEqual(history);
      expect(readSchemaTag(db)).toBe("maia.node-storage/v35");
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name LIKE 'project_metadata_previews%'",
          )
          .all(),
      ).toEqual([]);
      applyMigrations(db, 36, now);
      expect(rows(db, "project_metadata_previews")).toEqual([]);
    }),
);
