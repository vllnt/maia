import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  configuredConnection,
  databaseFileName,
  futureMigration,
  migratedTo,
  scopedConnection,
  scopedDirectory,
} from "../../testing/database-files.js";

import { storageCompatibilityOf } from "./compatibility.js";
import { LATEST_SCHEMA_VERSION } from "./migrations.js";
import { sqlitePolicy } from "./policy.js";

const nothing = (): void => {
  return;
};

/** A database in a scoped directory that stays open until the scope ends. */
const openDatabase = (prepare: Parameters<typeof configuredConnection>[1]) =>
  scopedDirectory.pipe(
    Effect.flatMap((directory) =>
      configuredConnection(join(directory, databaseFileName), prepare),
    ),
  );

const wrongTag =
  "UPDATE storage_metadata SET value = 'maia.node-storage/v999' WHERE key = 'schema_tag'";

const divergences: readonly (readonly [string, number, number])[] = [
  ["an edited checksum at the same schema number", LATEST_SCHEMA_VERSION, 3],
  ["an edited checksum below the latest schema", 12, 12],
];

layer(NodeFileSystem.layer)("storageCompatibilityOf", (it) => {
  it.effect("reads a database at this build's schema and history", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase(migratedTo(LATEST_SCHEMA_VERSION));

      expect(storageCompatibilityOf(database)).toEqual({
        schemaVersion: LATEST_SCHEMA_VERSION,
        verdict: "readable",
      });
    }),
  );

  [1, 12, LATEST_SCHEMA_VERSION - 1].forEach((version) => {
    it.effect(
      `needs a migration for an older schema ${String(version)} of the same history`,
      () =>
        Effect.gen(function* () {
          const database = yield* openDatabase(migratedTo(version));

          expect(storageCompatibilityOf(database)).toEqual({
            schemaVersion: version,
            verdict: "migrates",
          });
        }),
    );
  });

  it.effect("treats a blank database as one that migrates from schema 0", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase(nothing);

      expect(storageCompatibilityOf(database)).toEqual({
        schemaVersion: 0,
        verdict: "migrates",
      });
    }),
  );

  it.effect("reports a later schema with its migration as newer", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase(futureMigration);

      expect(storageCompatibilityOf(database)).toEqual({
        schemaVersion: LATEST_SCHEMA_VERSION + 1,
        verdict: "newer",
      });
    }),
  );

  it.effect("reports a bumped schema number alone as newer", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase((created) => {
        migratedTo(LATEST_SCHEMA_VERSION)(created);
        created.exec(
          `PRAGMA user_version = ${String(LATEST_SCHEMA_VERSION + 3)}`,
        );
      });

      expect(storageCompatibilityOf(database)).toEqual({
        schemaVersion: LATEST_SCHEMA_VERSION + 3,
        verdict: "newer",
      });
    }),
  );

  it.effect(
    "reports a later schema as newer without reading its migration table",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          created.exec(
            `CREATE TABLE schema_migrations (id INTEGER); PRAGMA user_version = ${String(LATEST_SCHEMA_VERSION + 1)}`,
          );
        });

        expect(storageCompatibilityOf(database)).toEqual({
          schemaVersion: LATEST_SCHEMA_VERSION + 1,
          verdict: "newer",
        });
      }),
  );

  it.effect("reports a migration this build does not know as newer", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase((created) => {
        migratedTo(LATEST_SCHEMA_VERSION)(created);
        created
          .prepare(
            "INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, 'future_change', 'future', '2026-10-23T00:00:00.000Z')",
          )
          .run(LATEST_SCHEMA_VERSION + 1);
      });

      expect(storageCompatibilityOf(database).verdict).toBe("newer");
    }),
  );

  divergences.forEach(([name, version, edited]) => {
    it.effect(`reports ${name} as diverged, not as migrating`, () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          migratedTo(version)(created);
          created.exec(
            `UPDATE schema_migrations SET checksum = 'edited' WHERE version = ${String(edited)}`,
          );
        });

        expect(storageCompatibilityOf(database)).toEqual({
          schemaVersion: version,
          verdict: "diverged",
        });
      }),
    );
  });

  it.effect(
    "keeps diverged when the schema tag disagrees as well, because the history is the established fault",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          migratedTo(12)(created);
          created.exec(
            "UPDATE schema_migrations SET checksum = 'edited' WHERE version = 12",
          );
          created.exec(wrongTag);
        });

        expect(storageCompatibilityOf(database)).toEqual({
          schemaVersion: 12,
          verdict: "diverged",
        });
      }),
  );

  it.effect("reports a renamed migration as diverged", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase((created) => {
        migratedTo(LATEST_SCHEMA_VERSION)(created);
        created.exec(
          "UPDATE schema_migrations SET name = 'renamed' WHERE version = 2",
        );
      });

      expect(storageCompatibilityOf(database).verdict).toBe("diverged");
    }),
  );

  it.effect("reports a missing migration row as diverged", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase((created) => {
        migratedTo(LATEST_SCHEMA_VERSION)(created);
        created.exec("DELETE FROM schema_migrations WHERE version = 5");
      });

      expect(storageCompatibilityOf(database).verdict).toBe("diverged");
    }),
  );

  it.effect(
    "judges the history against the schema the asking build supports",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase(migratedTo(12));

        expect(storageCompatibilityOf(database, 12).verdict).toBe("readable");
        expect(storageCompatibilityOf(database, 11).verdict).toBe("newer");
        expect(storageCompatibilityOf(database, 13).verdict).toBe("migrates");
      }),
  );

  it.effect("does not read a database that another application owns", () =>
    Effect.gen(function* () {
      const database = yield* openDatabase((created) => {
        created.exec(
          `PRAGMA application_id = ${String(sqlitePolicy.applicationId + 1)}`,
        );
      });

      expect(storageCompatibilityOf(database)).toEqual({
        verdict: "unreadable",
      });
    }),
  );

  it.effect(
    "does not read a schema tag that disagrees with the schema number",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          migratedTo(LATEST_SCHEMA_VERSION)(created);
          created.exec(wrongTag);
        });

        expect(storageCompatibilityOf(database)).toEqual({
          verdict: "unreadable",
        });
      }),
  );

  it.effect(
    "does not read a blank database that already carries a schema tag",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          created.exec(
            "CREATE TABLE storage_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL); INSERT INTO storage_metadata VALUES ('schema_tag', 'maia.node-storage/v7')",
          );
        });

        expect(storageCompatibilityOf(database)).toEqual({
          verdict: "unreadable",
        });
      }),
  );

  it.effect(
    "migrates a blank database whose metadata table holds no schema tag",
    () =>
      Effect.gen(function* () {
        const database = yield* openDatabase((created) => {
          created.exec(
            "CREATE TABLE storage_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
          );
        });

        expect(storageCompatibilityOf(database)).toEqual({
          schemaVersion: 0,
          verdict: "migrates",
        });
      }),
  );

  it.effect("does not read a file that is not a database", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = join(yield* scopedDirectory, databaseFileName);
      yield* fileSystem.writeFileString(
        path,
        "this is not a SQLite database, ".repeat(64),
      );
      const database = yield* scopedConnection(path);

      expect(storageCompatibilityOf(database)).toEqual({
        verdict: "unreadable",
      });
    }),
  );
});
