import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  readPragmaNumber,
} from "../../../schema/index.js";

it.effect(
  "upgrades v30 to immutable definition associations and reapplies latest idempotently",
  () =>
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
        const now = "2026-08-10T08:00:00.000Z";
        applyMigrations(db, 30, now);
        const before = db
          .prepare(
            "SELECT name, sql FROM sqlite_schema WHERE type = 'table' ORDER BY name",
          )
          .all();
        applyMigrations(db, 31, now);
        expect(readPragmaNumber(db, "PRAGMA user_version")).toBe(31);
        expect(
          db
            .prepare(
              "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name != 'session_agent_definitions' ORDER BY name",
            )
            .all(),
        ).toEqual(before);
        applyMigrations(db, LATEST_SCHEMA_VERSION, now);
        expect(readPragmaNumber(db, "PRAGMA user_version")).toBe(
          LATEST_SCHEMA_VERSION,
        );
        const schema = db
          .prepare("SELECT name, sql FROM sqlite_schema ORDER BY name")
          .all();
        applyMigrations(db, LATEST_SCHEMA_VERSION, now);
        expect(
          db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all(),
        ).toEqual(schema);
        expect(
          db
            .prepare("PRAGMA foreign_key_list(session_agent_definitions)")
            .all(),
        ).toEqual([
          expect.objectContaining({
            from: "session_id",
            table: "sessions",
            to: "session_id",
          }),
        ]);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(() =>
          db
            .prepare(
              "INSERT INTO session_agent_definitions VALUES ('missing', '{}')",
            )
            .run(),
        ).toThrow();
      });
    }).pipe(Effect.scoped),
);
