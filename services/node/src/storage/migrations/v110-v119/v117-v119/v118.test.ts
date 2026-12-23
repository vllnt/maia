import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 118;
const now = "2026-11-30T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const LINKS = "SELECT * FROM pr_links ORDER BY link_id";
const EVENTS = "SELECT * FROM pr_events ORDER BY link_id, event_key";

/** A v117 Node's App Connection, a watched link with a reading and two acted-on events. */
const populated = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  database.exec(`
    INSERT INTO github_connections(connection_id, name, app_id, installation_id,
      state, revision, created_at, updated_at)
    VALUES ('githubconn_a', 'example-org', 12345, 67890, 'active', 1, '${now}', '${now}');
    INSERT INTO pr_links(link_id, connection_id, session_id, repository, number,
      allowed_authors_json, watching, revision, created_at, updated_at,
      observation_json, poll_error)
    VALUES ('prlink_a', 'githubconn_a', 'session_a', 'example-org/example-repo', 7,
      '["alice"]', 1, 2, '${now}', '${now}', '{"state":"open"}', 'rate_limited');
    INSERT INTO pr_events(link_id, event_key, kind, wake, recorded_at)
    VALUES ('prlink_a', 'check:11', 'check_failed', 'delivered', '${now}'),
      ('prlink_a', 'comment:issue:21', 'comment', 'skipped', '${now}');
  `);
  return database;
};

const insertHostLink = (database: DatabaseSync, id: string) =>
  database
    .prepare(
      `INSERT INTO pr_links(link_id, connection_id, session_id, repository, number,
         allowed_authors_json, watching, revision, created_at, updated_at)
       VALUES (?, NULL, 'session_b', 'example-org/example-repo', 8, '[]', 1, 1, ?, ?)`,
    )
    .run(id, now, now);

const insertEvent = (database: DatabaseSync, linkId: string, kind: string) =>
  database
    .prepare(
      `INSERT INTO pr_events(link_id, event_key, kind, wake, recorded_at)
       VALUES (?, ?, ?, 'delivered', ?)`,
    )
    .run(linkId, `${kind}:1`, kind, now);

describe(`migration v${String(VERSION)} (pull requests through the host's gh)`, () => {
  it("keeps every link and event row as it was", () => {
    const database = populated();
    const links = database.prepare(LINKS).all();
    const events = database.prepare(EVENTS).all();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(LINKS).all()).toEqual(links);
    expect(database.prepare(EVENTS).all()).toEqual(events);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("stores a link that names no Connection, and still refuses an unknown one", () => {
    const database = migrated(VERSION);
    insertHostLink(database, "prlink_host");
    expect(
      database
        .prepare("SELECT connection_id IS NULL AS unnamed FROM pr_links")
        .get(),
    ).toEqual({ unnamed: 1 });
    expect(() =>
      database
        .prepare(
          `INSERT INTO pr_links(link_id, connection_id, session_id, repository, number,
             allowed_authors_json, watching, revision, created_at, updated_at)
           VALUES ('prlink_x', 'githubconn_missing', 'session_b', 'o/r', 9, '[]', 0, 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/FOREIGN KEY/u);
  });

  it("records every event kind a poll raises, and refuses any other", () => {
    const database = migrated(VERSION);
    insertHostLink(database, "prlink_host");
    [
      "checks_passed",
      "closed",
      "merged",
      "review_approved",
      "review_changes_requested",
    ].forEach((kind) => {
      insertEvent(database, "prlink_host", kind);
    });
    expect(() => {
      insertEvent(database, "prlink_host", "labelled");
    }).toThrow(/CHECK/u);
    expect(() => {
      insertEvent(database, "prlink_missing", "merged");
    }).toThrow(/FOREIGN KEY/u);
  });

  it("keeps one link per Session and pull request, whatever the case", () => {
    const database = migrated(VERSION);
    insertHostLink(database, "prlink_one");
    expect(() => {
      insertHostLink(database, "prlink_two");
    }).toThrow(/UNIQUE/u);
  });
});
