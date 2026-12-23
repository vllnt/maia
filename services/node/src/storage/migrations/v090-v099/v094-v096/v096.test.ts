import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-23T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertProject = (database: DatabaseSync, projectId: string): void => {
  database
    .prepare(
      `INSERT OR IGNORE INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_01', 'Home', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, 'Notes', 1, ?, ?, 'container_01')`,
    )
    .run(projectId, now, now);
};

const insertInstructions = (
  database: DatabaseSync,
  values: {
    readonly digest?: string;
    readonly projectId?: string;
    readonly revision?: number;
    readonly text?: string;
  } = {},
): void => {
  database
    .prepare(
      `INSERT INTO project_instructions(project_id, revision, text, digest, updated_at, command_id)
       VALUES (?, ?, ?, ?, ?, 'command_01')`,
    )
    .run(
      values.projectId ?? "project_a",
      values.revision ?? 1,
      values.text ?? "Run the tests.",
      values.digest ?? digest,
      now,
    );
};

describe("migration 96", () => {
  it("adds the empty instructions table and leaves the earlier schema alone", () => {
    const before = migrated(95);
    const names = () =>
      before
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => String(table.name));
    expect(names()).not.toContain("project_instructions");
    applyMigrations(before, 96, now);
    expect(names()).toContain("project_instructions");
    expect(
      before.prepare("SELECT count(*) AS n FROM project_instructions").get(),
    ).toEqual({ n: 0 });
  });

  it("keeps one row per Project and refuses a Project that does not exist", () => {
    const database = migrated(96);
    expect(() => {
      insertInstructions(database);
    }).toThrow(/FOREIGN KEY/u);
    insertProject(database, "project_a");
    insertInstructions(database);
    expect(() => {
      insertInstructions(database, { revision: 2 });
    }).toThrow(/UNIQUE|PRIMARY/u);
  });

  it("holds a cleared document as a row with empty text that keeps its revision", () => {
    const database = migrated(96);
    insertProject(database, "project_a");
    insertInstructions(database, { revision: 3, text: "" });
    expect(
      database.prepare("SELECT revision, text FROM project_instructions").get(),
    ).toEqual({ revision: 3, text: "" });
  });

  it("refuses a revision below one, an oversized text and a malformed digest", () => {
    const database = migrated(96);
    insertProject(database, "project_a");
    expect(() => {
      insertInstructions(database, { revision: 0 });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertInstructions(database, { text: "x".repeat(16_385) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertInstructions(database, { text: "é".repeat(8193) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertInstructions(database, { digest: "sha256:XYZ" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertInstructions(database, { text: "x".repeat(16_384) });
    }).not.toThrow();
  });
});
