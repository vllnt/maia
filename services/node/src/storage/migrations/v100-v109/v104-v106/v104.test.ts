import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-24T10:00:00.000Z";
const digest = (character: string) => `sha256:${character.repeat(64)}`;

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertBot = (
  database: DatabaseSync,
  values: {
    readonly digest?: string;
    readonly id: string;
    readonly name?: string;
    readonly role?: string;
  },
) => {
  database
    .prepare(
      `INSERT INTO node_principals(
         principal_id, kind, name, role, state, token_digest, created_at
       ) VALUES (?, 'bot', ?, ?, 'active', ?, ?)`,
    )
    .run(
      values.id,
      values.name ?? "front-desk",
      values.role ?? "reader",
      values.digest ?? digest("a"),
      now,
    );
};

const revoke = (database: DatabaseSync, id: string) =>
  database
    .prepare(
      `UPDATE node_principals SET state = 'revoked', revoked_at = ?
       WHERE principal_id = ?`,
    )
    .run(now, id);

describe("migration 104", () => {
  it("adds an empty principal table and leaves the earlier schema alone", () => {
    const before = migrated(103);
    expect(
      before
        .prepare(
          "SELECT name FROM sqlite_master WHERE name = 'node_principals'",
        )
        .all(),
    ).toEqual([]);
    applyMigrations(before, 104, now);
    expect(
      before.prepare("SELECT count(*) AS n FROM node_principals").get(),
    ).toEqual({ n: 0 });
  });

  it("holds one unique digest per token and never a token value", () => {
    const database = migrated(104);
    insertBot(database, { id: "principal_1" });
    expect(() => {
      insertBot(database, {
        digest: digest("a"),
        id: "principal_2",
        name: "back-office",
      });
    }).toThrow(/UNIQUE/u);
    ["a".repeat(43), "sha256:short", `md5:${"a".repeat(67)}`].forEach(
      (stored, index) => {
        expect(() => {
          insertBot(database, {
            digest: stored,
            id: `principal_x${String(index)}`,
            name: `bot-${String(index)}`,
          });
        }).toThrow(/CHECK/u);
      },
    );
  });

  it("allows two roles and the name grammar and nothing else", () => {
    const database = migrated(104);
    insertBot(database, { id: "principal_1", role: "operator" });
    ["admin", "owner", ""].forEach((role, index) => {
      expect(() => {
        insertBot(database, {
          digest: digest(String(index)),
          id: `principal_r${String(index)}`,
          name: `bot-${String(index)}`,
          role,
        });
      }).toThrow(/CHECK/u);
    });
    ["", "Front-Desk", "1bot", "bot name", "bot_name", "a".repeat(33)].forEach(
      (name, index) => {
        expect(() => {
          insertBot(database, {
            digest: digest(String(index + 3)),
            id: `principal_n${String(index)}`,
            name,
          });
        }).toThrow(/CHECK/u);
      },
    );
  });

  it("keeps a name unique among active bots and frees it when the bot is revoked", () => {
    const database = migrated(104);
    insertBot(database, { id: "principal_1" });
    expect(() => {
      insertBot(database, { digest: digest("b"), id: "principal_2" });
    }).toThrow(/UNIQUE/u);
    revoke(database, "principal_1");
    insertBot(database, { digest: digest("b"), id: "principal_2" });
    expect(
      database
        .prepare(
          "SELECT principal_id AS id, state FROM node_principals ORDER BY principal_id",
        )
        .all(),
    ).toEqual([
      { id: "principal_1", state: "revoked" },
      { id: "principal_2", state: "active" },
    ]);
  });

  it("changes a bot once, by a revoke, and never deletes or restores one", () => {
    const database = migrated(104);
    insertBot(database, { id: "principal_1" });
    expect(() => {
      database.exec("UPDATE node_principals SET role = 'operator'");
    }).toThrow(/revoke is its one change/u);
    expect(() => {
      database.exec("UPDATE node_principals SET name = 'other'");
    }).toThrow(/revoke is its one change/u);
    expect(() => {
      database.exec(
        "UPDATE node_principals SET token_digest = 'sha256:' || hex(zeroblob(32))",
      );
    }).toThrow(/revoke is its one change/u);
    expect(() => {
      database.exec("DELETE FROM node_principals");
    }).toThrow(/never deleted/u);
    revoke(database, "principal_1");
    expect(() => {
      database.exec(
        "UPDATE node_principals SET state = 'active', revoked_at = NULL",
      );
    }).toThrow(/revoke is its one change/u);
    expect(() => {
      database.exec("DELETE FROM node_principals");
    }).toThrow(/never deleted/u);
  });

  it("ties the revoke time to the revoked state", () => {
    const database = migrated(104);
    insertBot(database, { id: "principal_1" });
    expect(() => {
      database.exec(
        "UPDATE node_principals SET state = 'revoked', revoked_at = NULL",
      );
    }).toThrow(/CHECK/u);
  });
});
