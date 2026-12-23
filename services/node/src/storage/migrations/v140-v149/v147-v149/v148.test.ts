import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 148;
const now = "2026-12-07T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

type Row = {
  readonly containerId?: string;
  readonly kind?: string;
  readonly linkId?: string;
  readonly projectId?: string;
  readonly targetJson?: string;
  readonly targetKey?: string;
};

const insertLink = (database: DatabaseSync, row: Row = {}) =>
  database
    .prepare(
      `INSERT INTO project_links(link_id, container_id, project_id, kind, target_key,
         target_json, actor_id, state, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'actor_local_user', 'active', 1, ?, ?)`,
    )
    .run(
      row.linkId ?? `link_${"a".repeat(32)}`,
      row.containerId ?? "container_main",
      row.projectId ?? "project_remote01",
      row.kind ?? "folder",
      row.targetKey ?? "/srv/work",
      row.targetJson ?? '{"kind":"folder","path":"/srv/work"}',
      now,
      now,
    );

describe(`migration ${String(VERSION)} Project links`, () => {
  it("adds the empty link and preview tables to the previous store", () => {
    const database = migrated(VERSION - 1);
    applyMigrations(database, VERSION, now);
    expect(
      database.prepare("SELECT count(*) AS n FROM project_links").get(),
    ).toEqual({ n: 0 });
    expect(
      database.prepare("SELECT count(*) AS n FROM project_link_previews").get(),
    ).toEqual({ n: 0 });
  });

  it("holds a link for a Project this Node does not register", () => {
    const database = migrated(VERSION);
    expect(() => insertLink(database)).not.toThrow();
  });

  it("refuses malformed IDs, a kind its target does not carry, and a second row per target", () => {
    const database = migrated(VERSION);
    insertLink(database);
    [
      { linkId: `link_${"b".repeat(32)}` },
      { linkId: "link_short", targetKey: "/srv/a" },
      { linkId: `link_${"G".repeat(32)}`, targetKey: "/srv/b" },
      { containerId: "workspace_1", targetKey: "/srv/c" },
      { projectId: "repo_1", targetKey: "/srv/d" },
      { projectId: "project_*", targetKey: "/srv/e" },
      { kind: "repo", targetKey: "/srv/f" },
      { kind: "url", targetKey: "/srv/g" },
    ].forEach((row, index) => {
      expect(() =>
        insertLink(database, {
          linkId: `link_${String(index).padStart(32, "c")}`,
          ...row,
        }),
      ).toThrow();
    });
  });
});
