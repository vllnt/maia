import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  sqlitePolicy,
} from "../../schema/index.js";
import { nodeDatabaseInternals } from "../index.js";
import {
  acquire,
  makePaths,
  MIGRATIONS_MODULE_URL,
  PROCESS_MAX_OUTPUT_BYTES,
  PROCESS_TIMEOUT_MS,
  release,
} from "../testing/database-fixture.js";

describe("NodeDatabase", () => {
  it("rolls back the complete fresh migration batch after hard process interruption", async () => {
    const paths = await makePaths();
    const script = `
      import { DatabaseSync } from "node:sqlite";
      import { configureDatabase, migrationInternals } from ${JSON.stringify(MIGRATIONS_MODULE_URL)};
      const database = new DatabaseSync(process.argv[1]);
      configureDatabase(database);
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 1) process.exit(91);
        },
        appliedAt: "2026-08-09T00:00:00.000Z",
        database,
        targetVersion: 2,
      });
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
    expect(child.status, child.stderr).toBe(91);

    const database = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(database, "PRAGMA application_id")).toBe(0);
      expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(0);
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([]);
    } finally {
      database.close();
    }
    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const initialized = new DatabaseSync(paths.databasePath, {
      readOnly: true,
    });
    try {
      expect(readPragmaNumber(initialized, "PRAGMA application_id")).toBe(
        sqlitePolicy.applicationId,
      );
    } finally {
      initialized.close();
    }
  });

  it("rejects a foreign application identifier without claiming or migrating it", async () => {
    const paths = await makePaths();
    const foreignApplicationId = 0x12_34_56_78;
    const foreign = new DatabaseSync(paths.databasePath);
    try {
      foreign.exec(`PRAGMA application_id = ${String(foreignApplicationId)}`);
    } finally {
      foreign.close();
    }

    await expect(acquire(paths)).rejects.toMatchObject({
      code: "storage_corrupt",
    });
    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    try {
      expect(readPragmaNumber(preserved, "PRAGMA application_id")).toBe(
        foreignApplicationId,
      );
      expect(
        preserved
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([]);
    } finally {
      preserved.close();
    }
  });

  it("atomically rolls back and recovers the version five activation migration", async () => {
    const paths = await makePaths();
    const versionFour = await acquire(paths, 4);
    await release(versionFour);
    const script = `
      import { DatabaseSync } from "node:sqlite";
      import { configureDatabase, migrationInternals } from ${JSON.stringify(MIGRATIONS_MODULE_URL)};
      const database = new DatabaseSync(process.argv[1]);
      configureDatabase(database);
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 5) process.exit(91);
        },
        appliedAt: "2026-08-10T00:00:00.000Z",
        database,
        targetVersion: 5,
      });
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
    expect(child.status, child.stderr).toBe(91);

    const interrupted = new DatabaseSync(paths.databasePath, {
      readOnly: true,
    });
    expect(readPragmaNumber(interrupted, "PRAGMA user_version")).toBe(4);
    expect(
      interrupted
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_runtime_activations'",
        )
        .get(),
    ).toBeUndefined();
    interrupted.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
  });

  it("atomically rolls back and recovers the version six turn migration", async () => {
    const paths = await makePaths();
    const versionFive = await acquire(paths, 5);
    await release(versionFive);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 6) {
            throw new Error("turn migration interrupted");
          }
        },
        appliedAt: "2026-08-10T00:00:00.000Z",
        database: interrupted,
        targetVersion: 6,
      });
    }).toThrow(/turn migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(5);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_turns'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_turns'",
        )
        .get(),
    ).toEqual({ name: "session_turns" });
    upgraded.close();
  });

  it("atomically rolls back and recovers the version seven terminal migration", async () => {
    const paths = await makePaths();
    const versionSix = await acquire(paths, 6);
    await release(versionSix);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 7) {
            throw new Error("terminal migration interrupted");
          }
        },
        appliedAt: "2026-08-11T00:00:00.000Z",
        database: interrupted,
        targetVersion: 7,
      });
    }).toThrow(/terminal migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(6);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'terminals'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'terminals'",
        )
        .get(),
    ).toEqual({ name: "terminals" });
    upgraded.close();
  });

  it("atomically rolls back and recovers the version eight orchestration migration", async () => {
    const paths = await makePaths();
    const versionSeven = await acquire(paths, 7);
    await release(versionSeven);

    const interrupted = new DatabaseSync(paths.databasePath);
    configureDatabase(interrupted);
    expect(() => {
      migrationInternals.applyMigrationBatch({
        afterMigration: (version) => {
          if (version === 8) {
            throw new Error("orchestration migration interrupted");
          }
        },
        appliedAt: "2026-08-11T00:00:00.000Z",
        database: interrupted,
        targetVersion: 8,
      });
    }).toThrow(/orchestration migration interrupted/u);
    interrupted.close();

    const preserved = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(readPragmaNumber(preserved, "PRAGMA user_version")).toBe(7);
    expect(
      preserved
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'orchestration_runs'",
        )
        .get(),
    ).toBeUndefined();
    preserved.close();

    const recovered = await acquire(paths);
    expect(recovered.health().schemaVersion).toBe(
      nodeDatabaseInternals.latestSchemaVersion,
    );
    await release(recovered);
    const upgraded = new DatabaseSync(paths.databasePath, { readOnly: true });
    expect(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'orchestration_runs'",
        )
        .get(),
    ).toEqual({ name: "orchestration_runs" });
    upgraded.close();
  });
});
