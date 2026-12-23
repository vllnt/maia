import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-20T10:00:00.000Z";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertConnection = (database: DatabaseSync, id: string, name: string) => {
  database
    .prepare(
      `INSERT INTO github_connections(
         connection_id, name, app_id, installation_id, state, revision, created_at, updated_at
       ) VALUES (?, ?, 12345, 67890, 'active', 1, ?, ?)`,
    )
    .run(id, name, now, now);
};

const insertLink = (
  database: DatabaseSync,
  values: {
    readonly id: string;
    readonly number: number;
    readonly repository: string;
  },
) => {
  database
    .prepare(
      `INSERT INTO pr_links(
         link_id, connection_id, session_id, repository, number,
         allowed_authors_json, watching, revision, created_at, updated_at
       ) VALUES (?, 'connection_a', 'session_a', ?, ?, '[]', 0, 1, ?, ?)`,
    )
    .run(values.id, values.repository, values.number, now, now);
};

describe("migration 89", () => {
  it("adds the empty GitHub tables and leaves the earlier schema alone", () => {
    const before = migrated(88);
    const names = () =>
      before
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => String(table.name));
    expect(names()).not.toContain("pr_links");
    applyMigrations(before, 89, now);
    expect(names()).toEqual(
      expect.arrayContaining(["github_connections", "pr_events", "pr_links"]),
    );
    expect(before.prepare("SELECT count(*) AS n FROM pr_links").get()).toEqual({
      n: 0,
    });
  });

  it("keeps one Connection per name and a revoked or active state only", () => {
    const database = migrated(89);
    insertConnection(database, "connection_a", "example-org");
    expect(() => {
      insertConnection(database, "connection_b", "example-org");
    }).toThrow(/UNIQUE/u);
    expect(() => {
      database.prepare("UPDATE github_connections SET state = 'paused'").run();
    }).toThrow(/CHECK/u);
  });

  it("links one pull request to a Session once, whatever the repository's case", () => {
    const database = migrated(89);
    insertConnection(database, "connection_a", "example-org");
    insertLink(database, {
      id: "link_1",
      number: 12,
      repository: "example-org/example-repo",
    });
    expect(() => {
      insertLink(database, {
        id: "link_2",
        number: 12,
        repository: "Example-Org/Example-Repo",
      });
    }).toThrow(/UNIQUE/u);
    expect(() => {
      insertLink(database, {
        id: "link_3",
        number: 13,
        repository: "example-org/example-repo",
      });
    }).not.toThrow();
  });

  it("refuses a link to a Connection that does not exist and an unknown poll error", () => {
    const database = migrated(89);
    expect(() => {
      insertLink(database, { id: "link_1", number: 1, repository: "a/b" });
    }).toThrow(/FOREIGN KEY/u);
    insertConnection(database, "connection_a", "example-org");
    insertLink(database, { id: "link_1", number: 1, repository: "a/b" });
    expect(() => {
      database.prepare("UPDATE pr_links SET poll_error = 'boom'").run();
    }).toThrow(/CHECK/u);
  });

  it("remembers an event once per link", () => {
    const database = migrated(89);
    insertConnection(database, "connection_a", "example-org");
    insertLink(database, { id: "link_1", number: 1, repository: "a/b" });
    const remember = (key: string, wake: string) => {
      database
        .prepare(
          `INSERT INTO pr_events(link_id, event_key, kind, wake, recorded_at)
           VALUES ('link_1', ?, 'check_failed', ?, ?)`,
        )
        .run(key, wake, now);
    };
    remember("check:1", "delivered");
    expect(() => {
      remember("check:1", "delivered");
    }).toThrow(/UNIQUE|PRIMARY/u);
    expect(() => {
      remember("check:2", "pending");
    }).toThrow(/CHECK/u);
  });
});
