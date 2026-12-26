import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { describe, expect } from "vitest";

import type { ResolvedProfilePaths } from "../../../runtime/index.js";
import {
  databaseFilesHoldOutput,
  tablesHoldingOutput,
} from "../../../testing/access/index.js";
import { seedSessionTestWorkspace } from "../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../testing/processes/index.js";
import { scopedDirectory } from "../../../testing/storage/index.js";
import { applyMigrations, configureDatabase } from "../../schema/index.js";
import { nodeDatabaseInternals } from "../index.js";

const now = "2026-10-28T10:00:00.000Z";
const terminalId = "terminal_backup_scrub";
const marker = Buffer.from("MAIA-TM2A-BACKUP-SCRUB-77c2e9\n", "utf8");
const markerDigest = createHash("sha256").update(marker).digest("hex");
const markerTable =
  "CREATE TABLE storage_scrub_pending (marker INTEGER PRIMARY KEY CHECK (marker = 1)) STRICT";

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

const scopedPaths = scopedDirectory.pipe(Effect.map(pathsIn));

const scrubTest = (
  name: string,
  body: (
    paths: ResolvedProfilePaths,
  ) => Effect.Effect<void, unknown, FileSystem.FileSystem>,
) => {
  effectIt.effect(
    name,
    () =>
      scopedPaths.pipe(
        Effect.flatMap(body),
        Effect.scoped,
        Effect.provide(NodeFileSystem.layer),
      ),
    60_000,
  );
};

const openLatest = (paths: ResolvedProfilePaths, version?: number) =>
  nodeDatabaseInternals
    .acquireAtVersion(
      paths,
      version ?? nodeDatabaseInternals.latestSchemaVersion,
    )
    .pipe(Effect.flatMap((resource) => resource.release));

const backupDirectory = (paths: ResolvedProfilePaths) =>
  join(paths.stateDirectory, "migration-backups");

const backupPaths = (paths: ResolvedProfilePaths) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.readDirectory(backupDirectory(paths)),
    ),
    Effect.map((names) =>
      names.toSorted().map((name) => join(backupDirectory(paths), name)),
    ),
  );

const withRaw = <TValue>(
  path: string,
  use: (database: DatabaseSync) => TValue,
): TValue => {
  const database = new DatabaseSync(path);
  try {
    return use(database);
  } finally {
    database.close();
  }
};

/** A database one version before the output migration that stores `marker`. */
const storeOutput = (paths: ResolvedProfilePaths) =>
  openLatest(paths, 64).pipe(
    Effect.andThen(
      Effect.sync(() => {
        withRaw(paths.databasePath, (database) => {
          configureDatabase(database);
          seedSessionTestWorkspace(database, {
            projectId: "project_01",
            revision: 2n,
            workspaceId: "workspace_01",
          });
          seedRunningLiveTerminal(database, terminalId);
          database
            .prepare(
              `INSERT INTO terminal_live_chunks(
                terminal_id, chunk_cursor, generation, content, byte_length,
                line_count, content_digest, recorded_at
              ) VALUES (?, 1, 1, ?, ?, 1, ?, ?)`,
            )
            .run(terminalId, marker, marker.byteLength, markerDigest, now);
          database
            .prepare(
              `INSERT INTO terminal_live_events(
                terminal_id, event_cursor, generation, event_type,
                chunk_cursor, metadata_json, recorded_at
              ) VALUES (?, 1, 1, 'output', 1, '{}', ?)`,
            )
            .run(terminalId, now);
          database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
        });
      }),
    ),
  );

const pendingScrub = (path: string): boolean =>
  withRaw(
    path,
    (database) =>
      database
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name = 'storage_scrub_pending'",
        )
        .get() !== undefined,
  );

const filesHoldingOutput = (paths: ResolvedProfilePaths) =>
  backupPaths(paths).pipe(
    Effect.map((backups) =>
      [paths.databasePath, ...backups].filter((path) =>
        databaseFilesHoldOutput(path, marker),
      ),
    ),
  );

/** Free pages that keep `marker`, as a crash before the rewrite leaves them. */
const leaveFreedOutput = (path: string, table: string): void => {
  withRaw(path, (database) => {
    database.exec(`CREATE TABLE ${table}(content BLOB)`);
    const insert = database.prepare(`INSERT INTO ${table} VALUES (?)`);
    Array.from({ length: 64 }, () =>
      insert.run(Buffer.concat([marker, marker])),
    );
    database.exec(`DROP TABLE ${table}`);
    database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  });
};

describe("terminal output backup scrub", () => {
  scrubTest("scrubs the backup of an upgrade and keeps it usable", (paths) =>
    Effect.gen(function* () {
      yield* storeOutput(paths);

      yield* openLatest(paths);

      const backups = yield* backupPaths(paths);
      expect(backups).toHaveLength(1);
      expect(yield* filesHoldingOutput(paths)).toEqual([]);
      withRaw(backups[0] ?? "missing", (database) => {
        expect(
          database
            .prepare("SELECT user_version AS version FROM pragma_user_version")
            .get(),
        ).toEqual({ version: 64 });
        expect(tablesHoldingOutput(database, marker)).toEqual([]);
        expect(
          database
            .prepare("SELECT COUNT(*) AS n FROM terminal_live_chunks")
            .get(),
        ).toEqual({ n: 0 });
        expect(
          database
            .prepare(
              `SELECT state, chunk_head AS head, retained_bytes AS bytes
               FROM terminal_live_sessions WHERE terminal_id = ?`,
            )
            .get(terminalId),
        ).toEqual({ bytes: 0, head: 1, state: "running" });
        expect(
          database
            .prepare("SELECT COUNT(*) AS n FROM terminal_live_events")
            .get(),
        ).toEqual({ n: 0 });
      });
      expect(pendingScrub(paths.databasePath)).toBe(false);
    }),
  );

  scrubTest(
    "keeps the marker when the scrub fails and finishes later",
    (paths) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* storeOutput(paths);
        yield* fileSystem.makeDirectory(backupDirectory(paths), {
          mode: 0o700,
          recursive: true,
        });
        const broken = join(
          backupDirectory(paths),
          `migration-v10-${"0".repeat(32)}.sqlite`,
        );
        yield* fileSystem.writeFileString(broken, "this is not a database");

        const failure = yield* Effect.flip(openLatest(paths));

        expect(failure).toMatchObject({ code: "storage_failed" });
        expect(pendingScrub(paths.databasePath)).toBe(true);

        yield* fileSystem.remove(broken);
        yield* openLatest(paths);

        expect(pendingScrub(paths.databasePath)).toBe(false);
        expect(yield* filesHoldingOutput(paths)).toEqual([]);
      }),
  );

  scrubTest(
    "repeats the rewrite and the scrub after a crash before them",
    (paths) =>
      Effect.gen(function* () {
        yield* storeOutput(paths);
        yield* openLatest(paths);
        const [backup = "missing"] = yield* backupPaths(paths);
        // The crashed run: marker present, rows deleted, pages not rewritten.
        leaveFreedOutput(paths.databasePath, "left_in_main");
        leaveFreedOutput(backup, "left_in_backup");
        withRaw(paths.databasePath, (database) => {
          database.exec(markerTable);
        });
        expect(yield* filesHoldingOutput(paths)).toEqual([
          paths.databasePath,
          backup,
        ]);

        yield* openLatest(paths);

        expect(pendingScrub(paths.databasePath)).toBe(false);
        expect(yield* filesHoldingOutput(paths)).toEqual([]);
      }),
  );

  scrubTest(
    "leaves the rewrite to the main open for a second connection",
    (paths) =>
      Effect.gen(function* () {
        yield* storeOutput(paths);
        yield* openLatest(paths);
        leaveFreedOutput(paths.databasePath, "left_in_main");
        withRaw(paths.databasePath, (database) => {
          database.exec(markerTable);
        });
        const writer = new DatabaseSync(paths.databasePath);
        try {
          writer.exec("BEGIN IMMEDIATE");
          // The other callers open, apply migrations and close, as the
          // integration authorization manager does while the writer holds a lock.
          withRaw(paths.databasePath, (database) => {
            configureDatabase(database);
            database.exec("PRAGMA busy_timeout = 50");
            applyMigrations(
              database,
              nodeDatabaseInternals.latestSchemaVersion,
              now,
            );
          });
        } finally {
          writer.exec("ROLLBACK");
          writer.close();
        }

        expect(pendingScrub(paths.databasePath)).toBe(true);
        expect(databaseFilesHoldOutput(paths.databasePath, marker)).toBe(true);

        yield* openLatest(paths);

        expect(pendingScrub(paths.databasePath)).toBe(false);
        expect(yield* filesHoldingOutput(paths)).toEqual([]);
      }),
  );

  scrubTest(
    "keeps the marker and the log while a reader blocks the backup checkpoint",
    (paths) =>
      Effect.gen(function* () {
        yield* storeOutput(paths);
        yield* openLatest(paths);
        const [backup = "missing"] = yield* backupPaths(paths);
        leaveFreedOutput(backup, "left_in_backup");
        withRaw(paths.databasePath, (database) => {
          database.exec(markerTable);
        });
        const reader = new DatabaseSync(backup);
        reader.exec("BEGIN");
        reader.prepare("SELECT COUNT(*) FROM sqlite_schema").get();
        try {
          const failure = yield* Effect.flip(openLatest(paths));

          expect(failure).toMatchObject({ code: "storage_failed" });
          expect(pendingScrub(paths.databasePath)).toBe(true);
          expect(databaseFilesHoldOutput(backup, marker)).toBe(true);
        } finally {
          reader.exec("ROLLBACK");
          reader.close();
        }

        yield* openLatest(paths);

        expect(pendingScrub(paths.databasePath)).toBe(false);
        expect(yield* filesHoldingOutput(paths)).toEqual([]);
      }),
  );
});
