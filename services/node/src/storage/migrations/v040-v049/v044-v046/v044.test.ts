import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-29T10:00:00.000Z";
const holdId = `hold_${"a".repeat(32)}`;

describe("migration 44: emergency holds", () => {
  it("keeps a released hold released and its targets fixed", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 44, at);
    database
      .prepare(
        `INSERT INTO holds(hold_id, reason, running, state, revision,
           created_at, updated_at)
         VALUES (?, 'Incident drill', 'keep', 'active', 1, ?, ?)`,
      )
      .run(holdId, at, at);
    database
      .prepare(
        `INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
         VALUES (?, 'project', 'project_01', 0)`,
      )
      .run(holdId);
    database.exec(
      "UPDATE holds SET state = 'released', revision = 2 WHERE sequence = 1",
    );
    expect(() => {
      database.exec(
        "UPDATE holds SET state = 'active', revision = 3 WHERE sequence = 1",
      );
    }).toThrow(/stays released/u);
    expect(() => {
      database.exec("UPDATE hold_targets SET position = 1");
    }).toThrow(/immutable/u);
    expect(database.prepare("SELECT state FROM holds").all()).toEqual([
      { state: "released" },
    ]);
    database.close();
  });
});
