import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  verifyIntegrity,
} from "../../storage/schema/index.js";

import {
  makeMigratedTestDatabase,
  makeMigratedTestDatabaseFile,
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "./database.js";

const at = "2026-08-10T08:00:00.000Z";

const migratedAfresh = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

const roots: string[] = [];

afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

const newPath = (): string => {
  const root = mkdtempSync(join(tmpdir(), "maia-test-database-"));
  roots.push(root);
  return join(root, "node.sqlite");
};

const migratedFileAfresh = (path: string): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

const schema = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name",
    )
    .all();

const settings = (database: DatabaseSync) =>
  [
    "application_id",
    "foreign_keys",
    "max_page_count",
    "trusted_schema",
    "user_version",
  ].map((name) => database.prepare(`PRAGMA ${name}`).get());

const pragma = (database: DatabaseSync, name: string) =>
  Object.values(database.prepare(`PRAGMA ${name}`).get() ?? {});

/** What a file keeps or a connection sets that an in-memory database cannot show. */
const fileSettings = (database: DatabaseSync) => [
  ...settings(database),
  ...[
    "auto_vacuum",
    "busy_timeout",
    "encoding",
    "journal_mode",
    "journal_size_limit",
    "page_size",
    "synchronous",
    "temp_store",
    "wal_autocheckpoint",
  ].map((name) => database.prepare(`PRAGMA ${name}`).get()),
];

const ledger = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version",
    )
    .all();

/** The columns the migrations fill with a random value, so no two databases share them. */
const identity = new Map([["event_journal_meta", ["epoch", "node_id"]]]);

const rows = (database: DatabaseSync, table: string) =>
  database
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(
          ([column]) => identity.get(table)?.includes(column) !== true,
        ),
      ),
    );

const identityOf = (database: DatabaseSync) =>
  Object.values(
    database.prepare("SELECT epoch, node_id FROM event_journal_meta").get() ??
      {},
  );

const workspaces = (database: DatabaseSync) =>
  database.prepare("SELECT count(*) AS count FROM workspaces").get();

describe("test database", () => {
  it("is what running every migration leaves: schema, rows and connection settings", () => {
    const copy = makeMigratedTestDatabase(at);
    const afresh = migratedAfresh();
    expect(schema(copy)).toEqual(schema(afresh));
    expect(settings(copy)).toEqual(settings(afresh));
    const tables = schema(afresh).flatMap((row) =>
      row.type === "table" ? [String(row.name)] : [],
    );
    expect(tables.length).toBeGreaterThan(0);
    tables.forEach((table) => {
      expect(rows(copy, table), table).toEqual(rows(afresh, table));
    });
    copy.close();
    afresh.close();
  });

  it("has its own journal epoch and node ID, which stay guarded", () => {
    const first = makeMigratedTestDatabase(at);
    const second = makeMigratedTestDatabase(at);
    const afresh = migratedAfresh();
    const shape = [
      expect.stringMatching(/^[0-9a-f]{32}$/u),
      expect.stringMatching(/^node_[0-9a-f]{32}$/u),
    ];
    expect(identityOf(afresh)).toEqual(shape);
    expect(identityOf(first)).toEqual(shape);
    expect(identityOf(second)).toEqual(shape);
    expect(identityOf(first)[0]).not.toBe(identityOf(second)[0]);
    expect(identityOf(first)[1]).not.toBe(identityOf(second)[1]);
    expect(() =>
      first.prepare("UPDATE event_journal_meta SET node_id = 'node_x'").run(),
    ).toThrow(/never changes/u);
    first.close();
    second.close();
    afresh.close();
  });

  it("gives each caller its own database", () => {
    const first = makeSessionTestDatabase();
    const second = makeSessionTestDatabase();
    first.prepare("DELETE FROM workspaces").run();
    expect(workspaces(first)).toEqual({ count: 0 });
    expect(workspaces(second)).toEqual({ count: 1 });
    expect(workspaces(makeSessionTestDatabase())).toEqual({ count: 1 });
    first.close();
    second.close();
  });

  it("still refuses a row that breaks a foreign key", () => {
    const database = makeSessionTestDatabase();
    expect(() =>
      database
        .prepare(
          `INSERT INTO workspaces(
            workspace_id, project_id, name, kind, state, revision,
            created_at, updated_at
          ) VALUES ('workspace_02', 'project_missing', 'main', 'local-main', 'ready', 1, ?, ?)`,
        )
        .run(at, at),
    ).toThrow(/FOREIGN KEY/u);
    database.close();
  });
});

describe("test database file", () => {
  it("is what running every migration on a file leaves: schema, rows, ledger, file and connection settings", () => {
    const copyPath = newPath();
    const afreshPath = newPath();
    const copy = makeMigratedTestDatabaseFile(copyPath, at);
    const afresh = migratedFileAfresh(afreshPath);
    expect(schema(copy)).toEqual(schema(afresh));
    expect(ledger(copy)).toEqual(ledger(afresh));
    expect(ledger(copy).at(-1)).toMatchObject({
      version: LATEST_SCHEMA_VERSION,
    });
    expect(fileSettings(copy)).toEqual(fileSettings(afresh));
    expect(pragma(copy, "journal_mode")).toEqual(["wal"]);
    const tables = schema(afresh).flatMap((row) =>
      row.type === "table" ? [String(row.name)] : [],
    );
    expect(tables.length).toBeGreaterThan(0);
    tables.forEach((table) => {
      expect(rows(copy, table), table).toEqual(rows(afresh, table));
    });
    expect(statSync(copyPath).mode & 0o777).toBe(
      statSync(afreshPath).mode & 0o777,
    );
    copy.close();
    afresh.close();
  });

  it("is a whole file: it passes its integrity check and a Node reopens it as it is", () => {
    const path = newPath();
    const copy = makeMigratedTestDatabaseFile(path, at);
    expect(pragma(copy, "integrity_check")).toEqual(["ok"]);
    expect(copy.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const before = schema(copy);
    copy.close();
    const reopened = new DatabaseSync(path);
    configureDatabase(reopened);
    applyMigrations(reopened, LATEST_SCHEMA_VERSION, at);
    expect(() => {
      verifyIntegrity(reopened);
    }).not.toThrow();
    expect(schema(reopened)).toEqual(before);
    reopened.close();
  });

  it("lets a second connection read and write the file, which keeps what they commit", () => {
    const path = newPath();
    const first = makeMigratedTestDatabaseFile(path, at);
    const second = new DatabaseSync(path);
    configureDatabase(second);
    seedSessionTestWorkspace(first, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    expect(workspaces(second)).toEqual({ count: 1 });
    second.prepare("DELETE FROM workspaces").run();
    expect(workspaces(first)).toEqual({ count: 0 });
    seedSessionTestWorkspace(second, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_02",
    });
    first.close();
    second.close();
    const reopened = new DatabaseSync(path);
    configureDatabase(reopened);
    expect(workspaces(reopened)).toEqual({ count: 1 });
    reopened.close();
  });

  it("has its own journal epoch and node ID in each file, which stay guarded", () => {
    const first = makeMigratedTestDatabaseFile(newPath(), at);
    const second = makeMigratedTestDatabaseFile(newPath(), at);
    const afresh = migratedFileAfresh(newPath());
    const shape = [
      expect.stringMatching(/^[0-9a-f]{32}$/u),
      expect.stringMatching(/^node_[0-9a-f]{32}$/u),
    ];
    expect(identityOf(afresh)).toEqual(shape);
    expect(identityOf(first)).toEqual(shape);
    expect(identityOf(second)).toEqual(shape);
    expect(identityOf(first)[0]).not.toBe(identityOf(second)[0]);
    expect(identityOf(first)[1]).not.toBe(identityOf(second)[1]);
    expect(() =>
      first.prepare("UPDATE event_journal_meta SET node_id = 'node_x'").run(),
    ).toThrow(/never changes/u);
    first.close();
    second.close();
    afresh.close();
  });

  it("gives each file its own rows and refuses a path that exists, so a reopen never wipes a database", () => {
    const path = newPath();
    const first = makeMigratedTestDatabaseFile(path, at);
    seedSessionTestWorkspace(first, {
      projectId: "project_01",
      revision: 2n,
      workspaceId: "workspace_01",
    });
    const second = makeMigratedTestDatabaseFile(newPath(), at);
    expect(workspaces(second)).toEqual({ count: 0 });
    expect(() => makeMigratedTestDatabaseFile(path, at)).toThrow(/EEXIST/u);
    expect(workspaces(first)).toEqual({ count: 1 });
    first.close();
    second.close();
  });
});
