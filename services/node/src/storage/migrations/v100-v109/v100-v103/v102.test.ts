import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-24T10:00:00.000Z";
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
    readonly id: string;
    readonly kind: string;
    readonly secretName?: string;
    readonly sessionId?: string;
  },
) => {
  database
    .prepare(
      `INSERT INTO inbox_items(
         item_id, principal_id, kind, state, session_id, turn_id, secret_name,
         created_at, updated_at
       ) VALUES (?, 'actor_local_user', ?, 'open', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?)`,
    )
    .run(
      values.id,
      values.kind,
      values.sessionId ?? "",
      values.kind === "finished_session" ? "turn_a" : "",
      values.secretName ?? "",
      now,
      now,
    );
};

describe("migration 102", () => {
  it("keeps every inbox item and its indexes while it adds the secret request", () => {
    const before = migrated(101);
    const insertBefore = (id: string, kind: string, turn: string) =>
      before
        .prepare(
          `INSERT INTO inbox_items(
             item_id, principal_id, kind, state, session_id, turn_id, created_at, updated_at
           ) VALUES (?, 'actor_local_user', ?, 'open', 'session_a', NULLIF(?, ''), ?, ?)`,
        )
        .run(id, kind, turn, now, now);
    insertBefore(itemId("a"), "finished_session", "turn_a");
    expect(() => insertBefore(itemId("b"), "secret_request", "")).toThrow(
      /CHECK/u,
    );
    applyMigrations(before, 102, now);
    expect(
      before
        .prepare(
          "SELECT item_id AS id, kind, secret_name IS NULL AS unnamed FROM inbox_items",
        )
        .all(),
    ).toEqual([{ id: itemId("a"), kind: "finished_session", unnamed: 1 }]);
    expect(
      before
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'inbox_items' AND name LIKE 'inbox_items_%' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      "inbox_items_by_approval",
      "inbox_items_by_principal",
      "inbox_items_by_turn",
      "inbox_items_secret_requests_open",
    ]);
  });

  it("holds a secret request to a name and a Session, and nothing else to a name", () => {
    const database = migrated(102);
    expect(() => {
      insertItem(database, {
        id: itemId("a"),
        kind: "secret_request",
        secretName: "deploy_key",
        sessionId: "session_a",
      });
    }).not.toThrow();
    [
      { id: itemId("b"), kind: "secret_request", sessionId: "session_a" },
      {
        id: itemId("c"),
        kind: "secret_request",
        secretName: "deploy_key",
      },
      {
        id: itemId("d"),
        kind: "finished_session",
        secretName: "deploy_key",
        sessionId: "session_a",
      },
      {
        id: itemId("e"),
        kind: "secret_request",
        secretName: "1token",
        sessionId: "session_a",
      },
      {
        id: itemId("f"),
        kind: "secret_request",
        secretName: "has space",
        sessionId: "session_a",
      },
      {
        id: itemId("0"),
        kind: "secret_request",
        secretName: "a".repeat(65),
        sessionId: "session_a",
      },
    ].forEach((values) => {
      expect(() => {
        insertItem(database, values);
      }).toThrow(/CHECK/u);
    });
  });
});
