import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { DEFAULT_HOME } from "../../../../project-page/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 124;
const now = "2026-12-03T10:00:00.000Z";
/** A Project id at the protocol's 128-character bound. */
const LONGEST_PROJECT_ID = `project_${"a".repeat(120)}`;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const tables = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'project_page%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));

const insertProject = (database: DatabaseSync, projectId: string): void => {
  database
    .prepare(
      `INSERT OR IGNORE INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_01', 'Team', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       VALUES (?, 'Project', 1, ?, ?, 'container_01')`,
    )
    .run(projectId, now, now);
};

/** The Home v124 wrote: today's, with the goal block still bound to `goal.show` (K2 left stored Homes as they are). */
const V124_HOME = {
  ...DEFAULT_HOME,
  blocks: DEFAULT_HOME.blocks.map((block) =>
    block.id === "blk_goal" && block.type === "live"
      ? { ...block, body: { ...block.body, operation: "goal.show" } }
      : block,
  ),
};

describe(`migration ${String(VERSION)} Project Pages`, () => {
  it("had no Page tables before it", () => {
    const database = openAt(VERSION - 1);
    expect(tables(database)).toEqual([]);
    database.close();
  });

  it("gives every existing Project its Home at revision 1, the layout a new Project gets", () => {
    const database = openAt(VERSION - 1);
    insertProject(database, "project_01");
    insertProject(database, LONGEST_PROJECT_ID);
    applyMigrations(database, VERSION, now);
    expect(tables(database)).toEqual([
      "project_page_revisions",
      "project_pages",
    ]);
    const pages = database
      .prepare(
        `SELECT p.page_id AS pageId, p.project_id AS projectId, p.slug, p.state, r.operation,
           r.actor_json AS actor, r.snapshot_json AS snapshot, a.revision AS aggregate
         FROM project_pages AS p
         JOIN project_page_revisions AS r ON r.page_id = p.page_id
         JOIN aggregate_revisions AS a
           ON a.aggregate_type = 'project_page' AND a.aggregate_id = p.page_id
         ORDER BY p.page_id`,
      )
      .all();
    expect(pages.map(({ pageId }) => pageId)).toEqual([
      "project_01",
      LONGEST_PROJECT_ID,
    ]);
    pages.forEach((page) => {
      expect(page).toMatchObject({
        aggregate: 1,
        operation: "project.create",
        pageId: page.projectId,
        slug: "home",
        state: "active",
      });
      expect(JSON.parse(String(page.actor))).toEqual({
        principal: { id: "node", kind: "node" },
      });
      expect(JSON.parse(String(page.snapshot))).toEqual(V124_HOME);
    });
    database.close();
  });

  it("keeps one revision per Page, in the journal's aggregate row", () => {
    const database = openAt(VERSION);
    const columns = database
      .prepare("SELECT name FROM pragma_table_info('project_pages')")
      .all()
      .map(({ name }) => String(name));
    expect(columns).not.toContain("revision");
    database.close();
  });

  it("keeps revisions append-only and the Home active", () => {
    const database = openAt(VERSION - 1);
    insertProject(database, "project_01");
    applyMigrations(database, VERSION, now);
    expect(() => {
      database.exec("UPDATE project_page_revisions SET diff_summary = 'x'");
    }).toThrow("append-only");
    expect(() => {
      database.exec("DELETE FROM project_page_revisions");
    }).toThrow("append-only");
    expect(() => {
      database.exec("UPDATE project_pages SET state = 'archived'");
    }).toThrow("CHECK");
    database.close();
  });
});
