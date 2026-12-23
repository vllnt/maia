import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 131;
const now = "2026-12-04T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertLink = (
  database: DatabaseSync,
  row: {
    readonly id: string;
    readonly unlinkedAt?: string;
    readonly watching?: boolean;
  },
) =>
  database
    .prepare(
      `INSERT INTO pr_links(link_id, session_id, repository, number,
        allowed_authors_json, watching, revision, created_at, updated_at${row.unlinkedAt === undefined ? "" : ", unlinked_at"})
       VALUES (?, 'session_01', 'example-org/example-repo', 12, '[]', ?, 1, ?, ?${row.unlinkedAt === undefined ? "" : ", ?"})`,
    )
    .run(
      row.id,
      row.watching === true ? 1 : 0,
      now,
      now,
      ...(row.unlinkedAt === undefined ? [] : [row.unlinkedAt]),
    );

describe(`migration ${String(VERSION)} (pull request unlink)`, () => {
  it("keeps every earlier link, live", () => {
    const database = openAt(VERSION - 1);
    insertLink(database, { id: "prlink_01", watching: true });
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT link_id AS id, watching, unlinked_at AS unlinkedAt FROM pr_links",
        )
        .all(),
    ).toEqual([{ id: "prlink_01", unlinkedAt: nil, watching: 1 }]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("refuses a second live link to one pull request, and takes one beside an unlinked one", () => {
    const database = openAt(VERSION);
    insertLink(database, { id: "prlink_01", unlinkedAt: now });
    insertLink(database, { id: "prlink_02" });
    expect(() => {
      insertLink(database, { id: "prlink_03" });
    }).toThrow(/UNIQUE/u);
  });

  it("refuses an unlinked link that is still watched", () => {
    const database = openAt(VERSION);
    expect(() => {
      insertLink(database, {
        id: "prlink_01",
        unlinkedAt: now,
        watching: true,
      });
    }).toThrow(/CHECK/u);
  });

  it("refuses to migrate back one version and leaves the store as it was", () => {
    const database = openAt(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
