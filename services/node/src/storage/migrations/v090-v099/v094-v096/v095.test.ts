import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-22T10:00:00.000Z";
const itemId = (character: string) => `inbox_${character.repeat(32)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertItem = (
  database: DatabaseSync,
  values: {
    readonly approvalId?: string;
    readonly id: string;
    readonly kind?: string;
    readonly sessionId?: string;
    readonly snoozedUntil?: string;
    readonly state?: string;
    readonly turnId?: string;
  },
) => {
  database
    .prepare(
      `INSERT INTO inbox_items(
         item_id, principal_id, kind, state, approval_id, session_id, turn_id,
         snoozed_until, created_at, updated_at
       ) VALUES (?, 'actor_local_user', ?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
    )
    .run(
      values.id,
      values.kind ?? "finished_session",
      values.state ?? "open",
      values.approvalId ?? "",
      values.sessionId ?? "session_a",
      values.turnId ?? "",
      values.snoozedUntil ?? "",
      now,
      now,
    );
};

describe("migration 95", () => {
  it("adds the empty inbox table and leaves the earlier schema alone", () => {
    const before = migrated(94);
    const names = () =>
      before
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => String(table.name));
    expect(names()).not.toContain("inbox_items");
    applyMigrations(before, 95, now);
    expect(names()).toContain("inbox_items");
    expect(
      before.prepare("SELECT count(*) AS n FROM inbox_items").get(),
    ).toEqual({ n: 0 });
  });

  it("keeps one item per request and one result per turn", () => {
    const database = migrated(95);
    insertItem(database, {
      approvalId: "approval_a",
      id: itemId("a"),
      kind: "approval",
    });
    expect(() => {
      insertItem(database, {
        approvalId: "approval_a",
        id: itemId("b"),
        kind: "question",
      });
    }).toThrow(/UNIQUE/u);
    insertItem(database, { id: itemId("c"), turnId: "turn_a" });
    expect(() => {
      insertItem(database, { id: itemId("d"), turnId: "turn_a" });
    }).toThrow(/UNIQUE/u);
    expect(() => {
      insertItem(database, {
        id: itemId("e"),
        kind: "failed_turn",
        turnId: "turn_a",
      });
    }).not.toThrow();
  });

  it("refuses an item that names the wrong source, an unknown state and a snooze without a time", () => {
    const database = migrated(95);
    [
      { id: itemId("a"), kind: "approval" },
      { approvalId: "approval_a", id: itemId("b"), kind: "failed_turn" },
      { id: itemId("c"), kind: "chat" },
      { id: itemId("d"), state: "archived" },
      { id: itemId("e"), state: "snoozed" },
      { id: itemId("f"), snoozedUntil: now },
      { id: "inbox_1" },
    ].forEach((values) => {
      expect(() => {
        insertItem(database, values);
      }).toThrow(/CHECK/u);
    });
    expect(() => {
      insertItem(database, {
        id: itemId("a"),
        snoozedUntil: now,
        state: "snoozed",
      });
    }).not.toThrow();
  });
});
