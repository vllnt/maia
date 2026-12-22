import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";

const insert = (
  database: DatabaseSync,
  row: {
    readonly digest: string;
    readonly kind: string;
    readonly state: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO discovery_previews(preview_digest, kind, actor_id,
         command_id, preview_json, expires_at, state)
       VALUES (?, ?, 'actor', ?, '{"preview":1}', ?, ?)`,
    )
    .run(
      row.digest.repeat(64),
      row.kind,
      `command_${row.digest}`,
      now,
      row.state,
    );

const rows = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT preview_digest AS digest, kind, actor_id AS actor,
         command_id AS command, preview_json AS json, expires_at AS expires,
         state
       FROM discovery_previews ORDER BY preview_digest`,
    )
    .all();

/** The kinds migration 49 admits beside `adopt`, read from its own CHECK. */
const retiredKinds = (database: DatabaseSync): readonly string[] => {
  const table = database
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'discovery_previews'",
    )
    .get();
  const kinds = /kind IN \(([^)]*)\)/u.exec(String(table?.sql))?.[1] ?? "";
  return [...kinds.matchAll(/'([^']+)'/gu)]
    .map((match) => match[1] ?? "")
    .filter((kind) => kind !== "adopt");
};

describe("migration 52: adoption previews only", () => {
  it("keeps adoption previews, drops retired kinds and refuses them after", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 51, now);
    const [retired] = retiredKinds(database);
    expect(retired).toBeDefined();
    insert(database, { digest: "a", kind: "adopt", state: "open" });
    insert(database, { digest: "b", kind: "adopt", state: "confirmed" });
    insert(database, { digest: "c", kind: retired ?? "", state: "open" });
    const adoptions = rows(database).filter((row) => row.kind === "adopt");

    applyMigrations(database, 52, now);

    expect(rows(database)).toEqual(adoptions);
    expect(retiredKinds(database)).toEqual([]);
    expect(() =>
      insert(database, { digest: "d", kind: retired ?? "", state: "open" }),
    ).toThrow();
    expect(() =>
      insert(database, { digest: "e", kind: "adopt", state: "used" }),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          `INSERT INTO discovery_previews(preview_digest, kind, actor_id,
             command_id, preview_json, expires_at, state)
           VALUES (?, 'adopt', 'actor', 'command_a', '{}', ?, 'open')`,
        )
        .run("g".repeat(64), now),
    ).toThrow();
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    insert(database, { digest: "f", kind: "adopt", state: "open" });
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'discovery_previews' AND name = 'discovery_previews_expiry'",
        )
        .all(),
    ).toHaveLength(1);
    database.close();
  });
});
