import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect, vi } from "vitest";

import {
  migrationFourteenFreshSql,
  migrationFourteenSql,
} from "../migrations/v009-v019/index.js";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  migrationInternals,
  readPragmaNumber,
  readPragmaString,
} from "./migrations.js";

// A hang guard: the tests migrate SQLite databases up to the latest schema,
// up to 1.5 s idle, and each new migration adds to that.
vi.setConfig({ testTimeout: 15_000 });

const recordedAt = "2026-09-07T01:00:00.000Z";
const historicalFourteenChecksum =
  "9c9306e2d7324233b5924e88f37571c2dc64c8026cf5642d425c5988dc92d50b";
const pragmaSql = [
  "PRAGMA application_id",
  "PRAGMA auto_vacuum",
  "PRAGMA busy_timeout",
  "PRAGMA foreign_keys",
  "PRAGMA journal_mode",
  "PRAGMA journal_size_limit",
  "PRAGMA locking_mode",
  "PRAGMA max_page_count",
  "PRAGMA page_size",
  "PRAGMA secure_delete",
  "PRAGMA synchronous",
  "PRAGMA temp_store",
  "PRAGMA trusted_schema",
  "PRAGMA user_version",
  "PRAGMA wal_autocheckpoint",
] as const;

const quoteIdentifier = (value: string): string =>
  `"${value.replaceAll('"', '""')}"`;

const snapshot = (database: DatabaseSync): unknown => {
  const schema = database
    .prepare(
      `SELECT type, name, tbl_name AS tableName, sql
       FROM sqlite_schema
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all() as unknown as readonly {
    readonly name: string;
    readonly type: string;
  }[];
  const tables = schema
    .filter(({ type }) => type === "table")
    .map(({ name }) => name);
  return {
    foreignKeyCheck: database.prepare("PRAGMA foreign_key_check").all(),
    foreignKeys: tables.map((table) => ({
      rows: database
        .prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`)
        .all(),
      table,
    })),
    indexes: tables.map((table) => ({
      rows: database
        .prepare(`PRAGMA index_list(${quoteIdentifier(table)})`)
        .all()
        .map((index) => {
          const name = (index as { readonly name: string }).name;
          return {
            ...index,
            columns: database
              .prepare(`PRAGMA index_xinfo(${quoteIdentifier(name)})`)
              .all(),
          };
        }),
      table,
    })),
    metadata: database
      .prepare("SELECT key, value FROM storage_metadata ORDER BY key")
      .all(),
    migrationHistory: database
      .prepare(
        `SELECT version, name, checksum, applied_at AS appliedAt
         FROM schema_migrations ORDER BY version`,
      )
      .all(),
    pragmas: Object.fromEntries(
      pragmaSql.map((sql) => [sql, database.prepare(sql).all()]),
    ),
    quickCheck: database.prepare("PRAGMA quick_check(1)").all(),
    schema,
    sqliteSequence: database
      .prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
      .all(),
    tableCounts: Object.fromEntries(
      tables.map((table) => [
        table,
        database
          .prepare(`SELECT COUNT(*) AS value FROM ${quoteIdentifier(table)}`)
          .get(),
      ]),
    ),
  };
};

const makeDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  return database;
};

type FourteenRouteObservation = {
  readonly sql: "fresh" | "historical";
  readonly transactionActive: boolean;
};

const observeFourteenRoute = (database: DatabaseSync) => {
  const observations: FourteenRouteObservation[] = [];
  const proxy = new Proxy(database, {
    get(target, property) {
      if (property === "exec") {
        return (sql: string): void => {
          if (
            sql === migrationFourteenSql ||
            sql === migrationFourteenFreshSql
          ) {
            observations.push({
              sql: sql === migrationFourteenFreshSql ? "fresh" : "historical",
              transactionActive: database.isTransaction,
            });
          }
          database.exec(sql);
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function"
        ? (value.bind(target) as unknown)
        : value;
    },
  });
  return { database: proxy, observations };
};

const migrateFresh = (targetVersion: number): DatabaseSync => {
  const database = makeDatabase();
  applyMigrations(database, targetVersion, recordedAt);
  return database;
};

const migrateThroughHistoricalFourteen = (
  targetVersion: number,
): DatabaseSync => {
  const database = makeDatabase();
  applyMigrations(database, 13, recordedAt);
  applyMigrations(database, targetVersion, recordedAt);
  return database;
};

const seedSessionAfterThirteen = (database: DatabaseSync): void => {
  database.exec(`
    INSERT INTO projects(
      project_id, name, revision, created_at, updated_at
    ) VALUES ('project_task181', 'Task 181', 1, '${recordedAt}', '${recordedAt}');
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at,
      updated_at
    ) VALUES (
      'workspace_task181', 'project_task181', 'Task 181', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, state, revision,
      created_at, updated_at
    ) VALUES (
      'session_task181', 'workspace_task181', 1, 'codex', 'idle', 1,
      '${recordedAt}', '${recordedAt}'
    );
  `);
};

const expectStorageCorrupt = (use: () => void): void => {
  try {
    use();
    throw new Error("expected storage_corrupt");
  } catch (error) {
    expect(error).toMatchObject({ code: "storage_corrupt" });
  }
};

describe("migration registry", () => {
  effectIt.effect(
    "numbers its migrations 1 to N without a gap, so the latest schema version is the last number",
    () =>
      Effect.sync(() => {
        const { migrations } = migrationInternals;
        // The first misnumbered migration is the gap: its position is one below its number.
        const misnumbered = migrations
          .map(({ name, version }, index) => ({ index, name, version }))
          .filter(({ index, version }) => version !== index + 1);

        expect(misnumbered.slice(0, 1)).toEqual([]);
        expect(LATEST_SCHEMA_VERSION).toBe(migrations.at(-1)?.version);
      }),
  );
});

describe("fresh schema-v14 migration route", () => {
  effectIt.effect(
    "keeps the historical schema-v14 checksum and statement counts authoritative",
    () =>
      Effect.sync(() => {
        expect(
          createHash("sha256").update(migrationFourteenSql).digest("hex"),
        ).toBe(historicalFourteenChecksum);
        expect(
          migrationFourteenSql
            .split(";\n")
            .map((sql) => sql.trim())
            .filter(Boolean),
        ).toHaveLength(27);
        expect(
          migrationFourteenFreshSql
            .split(";\n")
            .map((sql) => sql.trim())
            .filter(Boolean),
        ).toHaveLength(14);
        expect(migrationFourteenFreshSql).toContain(
          'REFERENCES "sessions"(session_id) ON DELETE RESTRICT',
        );
      }),
  );

  Array.from(
    { length: LATEST_SCHEMA_VERSION - 13 },
    (_, index) => index + 14,
  ).forEach((targetVersion) => {
    effectIt.effect(
      `matches fresh and historical routes through v${String(targetVersion)}`,
      () =>
        Effect.sync(() => {
          const historical = migrateThroughHistoricalFourteen(targetVersion);
          const fresh = migrateFresh(targetVersion);
          try {
            expect(snapshot(fresh)).toEqual(snapshot(historical));
            expect(fresh.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
            expect(readPragmaString(fresh, "PRAGMA quick_check(1)")).toBe("ok");
          } finally {
            fresh.close();
            historical.close();
          }
        }),
    );
  });

  effectIt.effect(
    "uses the direct route only for a genuinely empty v0 batch with empty v14 sources",
    () =>
      Effect.sync(() => {
        const freshFourteen = makeDatabase();
        const freshRoute = observeFourteenRoute(freshFourteen);
        migrationInternals.applyMigrationBatch({
          appliedAt: recordedAt,
          database: freshRoute.database,
          targetVersion: 14,
        });
        expect(freshRoute.observations).toEqual([
          { sql: "fresh", transactionActive: true },
        ]);
        const historicalHistory = migrateThroughHistoricalFourteen(14);
        expect(
          freshFourteen
            .prepare(
              "SELECT name, checksum, applied_at AS appliedAt FROM schema_migrations WHERE version = 14",
            )
            .get(),
        ).toEqual(
          historicalHistory
            .prepare(
              "SELECT name, checksum, applied_at AS appliedAt FROM schema_migrations WHERE version = 14",
            )
            .get(),
        );
        freshFourteen.close();
        historicalHistory.close();

        const nonFreshV13 = migrateFresh(13);
        const nonFreshRoute = observeFourteenRoute(nonFreshV13);
        migrationInternals.applyMigrationBatch({
          appliedAt: recordedAt,
          database: nonFreshRoute.database,
          targetVersion: 14,
        });
        expect(nonFreshRoute.observations).toEqual([
          { sql: "historical", transactionActive: true },
        ]);
        const freshReference = migrateFresh(14);
        expect(snapshot(nonFreshV13)).toEqual(snapshot(freshReference));
        nonFreshV13.close();
        freshReference.close();

        const populatedV13 = migrateFresh(13);
        seedSessionAfterThirteen(populatedV13);
        const populatedRoute = observeFourteenRoute(populatedV13);
        migrationInternals.applyMigrationBatch({
          appliedAt: recordedAt,
          database: populatedRoute.database,
          targetVersion: 14,
        });
        expect(populatedRoute.observations).toEqual([
          { sql: "historical", transactionActive: true },
        ]);
        expect(
          populatedV13
            .prepare(
              "SELECT runtime, profile FROM sessions WHERE session_id = 'session_task181'",
            )
            .get(),
        ).toEqual({ profile: "codex", runtime: "codex" });
        populatedV13.close();

        const intermediateV0 = makeDatabase();
        intermediateV0.exec(`CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL,
    name TEXT UNIQUE NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE storage_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`);
        const intermediateRoute = observeFourteenRoute(intermediateV0);
        migrationInternals.applyMigrationBatch({
          appliedAt: recordedAt,
          database: intermediateRoute.database,
          targetVersion: LATEST_SCHEMA_VERSION,
        });
        expect(intermediateRoute.observations).toEqual([
          { sql: "historical", transactionActive: true },
        ]);
        const intermediateReference = migrateFresh(LATEST_SCHEMA_VERSION);
        expect(snapshot(intermediateV0)).toEqual(
          snapshot(intermediateReference),
        );
        intermediateV0.close();
        intermediateReference.close();

        const hookDatabase = makeDatabase();
        const hookRoute = observeFourteenRoute(hookDatabase);
        let transactionObservedAtThirteen = false;
        migrationInternals.applyMigrationBatch({
          afterMigration: (version) => {
            if (version !== 13) return;
            transactionObservedAtThirteen = hookDatabase.isTransaction;
            seedSessionAfterThirteen(hookDatabase);
          },
          appliedAt: recordedAt,
          database: hookRoute.database,
          targetVersion: 14,
        });
        expect(transactionObservedAtThirteen).toBe(true);
        expect(hookRoute.observations).toEqual([
          { sql: "historical", transactionActive: true },
        ]);
        expect(
          hookDatabase
            .prepare(
              "SELECT session_id AS sessionId, runtime, profile FROM sessions WHERE session_id = 'session_task181'",
            )
            .get(),
        ).toEqual({
          profile: "codex",
          runtime: "codex",
          sessionId: "session_task181",
        });
        hookDatabase.close();

        const alreadyFourteen = migrateFresh(14);
        const alreadyRoute = observeFourteenRoute(alreadyFourteen);
        let afterMigrationCalls = 0;
        migrationInternals.applyMigrationBatch({
          afterMigration: () => {
            afterMigrationCalls += 1;
          },
          appliedAt: recordedAt,
          database: alreadyRoute.database,
          targetVersion: 14,
        });
        expect(afterMigrationCalls).toBe(0);
        expect(alreadyRoute.observations).toEqual([]);
        alreadyFourteen.close();
      }),
  );

  effectIt.effect("rejects foreign ownership and corrupt history", () =>
    Effect.sync(() => {
      const foreign = makeDatabase();
      foreign.exec("PRAGMA application_id = 123456789");
      expectStorageCorrupt(() => {
        applyMigrations(foreign, LATEST_SCHEMA_VERSION, recordedAt);
      });
      expect(readPragmaNumber(foreign, "PRAGMA user_version")).toBe(0);
      foreign.close();

      const corrupt = migrateFresh(13);
      corrupt.exec(
        "UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 13",
      );
      expectStorageCorrupt(() => {
        applyMigrations(corrupt, LATEST_SCHEMA_VERSION, recordedAt);
      });
      expect(readPragmaNumber(corrupt, "PRAGMA user_version")).toBe(13);
      corrupt.close();
    }),
  );

  // One test per fault point, so each real-file SQLite run gets its own
  // timeout instead of sharing one.
  Array.from(
    { length: LATEST_SCHEMA_VERSION },
    (_, index) => index + 1,
  ).forEach((faultVersion) => {
    effectIt.effect(
      `rolls back cleanly when migration v${String(faultVersion)} faults`,
      () =>
        Effect.sync(() => {
          const directory = mkdtempSync(join(tmpdir(), "maia-task181-"));
          const path = join(directory, "fault.sqlite3");
          try {
            const database = new DatabaseSync(path);
            configureDatabase(database);
            expect(() => {
              migrationInternals.applyMigrationBatch({
                afterMigration: (version) => {
                  if (version === faultVersion) {
                    throw new Error("task181 injected migration fault");
                  }
                },
                appliedAt: recordedAt,
                database,
                targetVersion: LATEST_SCHEMA_VERSION,
              });
            }).toThrow("task181 injected migration fault");
            database.close();

            const reopened = new DatabaseSync(path);
            expect(
              reopened
                .prepare(
                  "SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
                )
                .all(),
              `fault v${String(faultVersion)}`,
            ).toEqual([]);
            expect(readPragmaNumber(reopened, "PRAGMA application_id")).toBe(0);
            expect(readPragmaNumber(reopened, "PRAGMA user_version")).toBe(0);
            expect(reopened.prepare("PRAGMA foreign_key_check").all()).toEqual(
              [],
            );
            expect(readPragmaString(reopened, "PRAGMA quick_check(1)")).toBe(
              "ok",
            );
            reopened.close();
          } finally {
            rmSync(directory, { force: true, recursive: true });
          }
        }),
    );
  });
});
