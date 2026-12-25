import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import { scopedConnection } from "../../../testing/database-files.js";
import { readPragmaNumber } from "../../schema/index.js";
import { createMigrationBackup } from "../file/index.js";
import { nodeDatabaseInternals } from "../index.js";
import {
  acquire,
  commit,
  databaseWithLoggedCommits,
  digest,
  makeCommand,
  makePaths,
  PROCESS_MAX_OUTPUT_BYTES,
  PROCESS_TIMEOUT_MS,
  release,
  scopedPaths,
  storageTest,
} from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
  it("creates and verifies a private backup before a real migration", async () => {
    const paths = await makePaths();
    const versionOne = await acquire(paths, 1);
    await release(versionOne);
    const current = await acquire(paths);
    const directory = join(paths.stateDirectory, "migration-backups");
    const entries = await readdir(directory);
    expect(entries).toHaveLength(1);
    const backup = new DatabaseSync(join(directory, entries[0] ?? "missing"), {
      readOnly: true,
    });
    expect(readPragmaNumber(backup, "PRAGMA user_version")).toBe(1);
    expect(
      backup
        .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
        .get(),
    ).toEqual({ value: "maia.node-storage/v1" });
    backup.close();
    await release(current);
  });

  storageTest(
    "backs up every commit once the log is fully checkpointed",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      const writer = yield* databaseWithLoggedCommits(paths, false);

      yield* Effect.promise(() => createMigrationBackup(writer, paths, 1));

      const directory = join(paths.stateDirectory, "migration-backups");
      const [name] = yield* fileSystem.readDirectory(directory);
      const backup = yield* scopedConnection(
        join(directory, name ?? "missing"),
        {
          readOnly: true,
        },
      );
      expect(
        backup.prepare("SELECT value FROM marker ORDER BY rowid").all(),
      ).toEqual([{ value: "a" }, { value: "b" }, { value: "c" }]);
    }),
  );

  storageTest(
    "refuses a backup while a reader keeps commits in the log, and writes none",
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const paths = yield* scopedPaths;
      const writer = yield* databaseWithLoggedCommits(paths, true);

      yield* Effect.promise(() =>
        expect(createMigrationBackup(writer, paths, 1)).rejects.toMatchObject({
          code: "storage_failed",
          retryable: true,
        }),
      );

      expect(
        yield* fileSystem.exists(
          join(paths.stateDirectory, "migration-backups"),
        ),
      ).toBe(false);
    }),
  );

  it("advances version two and preserves valid sentinel-looking identities", async () => {
    const paths = await makePaths();
    const versionTwo = await acquire(paths, 2);
    await release(versionTwo);

    const legacy = new DatabaseSync(paths.databasePath);
    legacy.exec("BEGIN IMMEDIATE");
    try {
      legacy
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          "command_legacy_01",
          "receipt_legacy_01",
          "project.create",
          digest("legacy-project"),
          '{"id":"project_legacy_01"}',
          "2026-08-09T00:00:00.000Z",
        );
      legacy
        .prepare(
          `INSERT INTO domain_events(
            global_sequence, aggregate_type, aggregate_id,
            aggregate_sequence, event_type, payload_json, recorded_at,
            command_id
          ) VALUES (1, 'target_legacy', 'target_legacy', 1,
            'project.created', '{}', '2026-08-09T00:00:00.000Z',
            'command_legacy_01')`,
        )
        .run();
      legacy.exec("COMMIT");
    } catch (error) {
      legacy.exec("ROLLBACK");
      throw error;
    } finally {
      legacy.close();
    }

    const upgraded = await acquire(paths);
    expect(upgraded.health()).toMatchObject({
      schemaTag: nodeDatabaseInternals.schemaTagForVersion(
        nodeDatabaseInternals.latestSchemaVersion,
      ),
      schemaVersion: nodeDatabaseInternals.latestSchemaVersion,
    });
    expect(
      await Effect.runPromise(upgraded.getReceipt("command_legacy_01")),
    ).toEqual({
      method: "receipt.get",
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "1",
        commandId: "command_legacy_01",
        createdAt: "2026-08-09T00:00:00.000Z",
        eventCursor: "1",
        method: "project.create",
        receiptId: "receipt_legacy_01",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "target_legacy", type: "target_legacy" },
        updatedAt: "2026-08-09T00:00:00.000Z",
      },
      result: { id: "project_legacy_01" },
    });
    await release(upgraded);

    const writable = new DatabaseSync(paths.databasePath);
    expect(() =>
      writable
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at
          ) VALUES ('command_unattributed', 'receipt_unattributed',
            'project.create', ?, '{}', 0, '2026-08-09T00:00:00.000Z')`,
        )
        .run(digest("unattributed")),
    ).toThrow(/identity is required/u);
    writable.close();

    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(
        nodeDatabaseInternals.latestSchemaVersion,
      );
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('projects','repositories','sessions','session_runtime_activations','workspaces','workspace_checkouts') ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "projects" },
        { name: "repositories" },
        { name: "session_runtime_activations" },
        { name: "sessions" },
        { name: "workspace_checkouts" },
        { name: "workspaces" },
      ]);
    } finally {
      database.close();
    }
  });

  it("rolls back migration when a legacy receipt has no attributable event", async () => {
    const paths = await makePaths();
    const versionTwo = await acquire(paths, 2);
    await release(versionTwo);
    const legacy = new DatabaseSync(paths.databasePath);
    legacy
      .prepare(
        `INSERT INTO command_receipts(
          command_id, receipt_id, method, request_digest, result_json,
          event_cursor, created_at
        ) VALUES (?, ?, ?, ?, '{}', 0, ?)`,
      )
      .run(
        "command_orphaned_legacy",
        "receipt_orphaned_legacy",
        "project.create",
        digest("orphaned-legacy"),
        "2026-08-09T00:00:00.000Z",
      );
    legacy.close();

    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
    const unchanged = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(unchanged, "PRAGMA user_version")).toBe(2);
    expect(
      unchanged
        .prepare(
          "SELECT command_id AS commandId FROM command_receipts WHERE command_id = ?",
        )
        .get("command_orphaned_legacy"),
    ).toEqual({ commandId: "command_orphaned_legacy" });
    unchanged.close();
  });

  it("rolls back an uncommitted real-process transaction after hard exit", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    await release(resource);
    const script = `
      import { DatabaseSync } from "node:sqlite";
      const database = new DatabaseSync(process.argv[1]);
      database.exec("BEGIN IMMEDIATE");
      database.prepare("INSERT INTO command_receipts(command_id,receipt_id,method,request_digest,result_json,event_cursor,created_at,actor_id,target_type,target_id) VALUES (?,?,?,?,?,0,?,?,?,?)").run("command_01","receipt_crash","project.create","${digest("project.create:Maia")}","{}","2026-08-09T00:00:00.000Z","actor_local_user","project","project_01");
      process.exit(91);
    `;
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", script, paths.databasePath],
      {
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(91);
    const recovered = await acquire(paths);
    const recoveredResult = await commit(recovered, makeCommand());
    expect(recoveredResult.duplicate).toBe(false);
    await release(recovered);
  });
});
