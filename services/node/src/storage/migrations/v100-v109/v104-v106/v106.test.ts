import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 106;
const now = "2026-11-26T10:00:00.000Z";
const later = "2026-11-27T10:00:00.000Z";
const ITEM = `inbox_${"a".repeat(32)}`;
const BOT = "principal_bot";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertProposal = (
  database: DatabaseSync,
  fields: { readonly expiresAt?: string; readonly itemId?: string } = {},
) =>
  database
    .prepare(
      `INSERT INTO inbox_confirmations(
         item_id, bot_principal_id, operation, input_json, input_digest,
         targets_json, request_digest, status, created_at, expires_at
       ) VALUES (?, ?, 'session.archive', '{}', ?, '[]', ?, 'pending', ?, ?)`,
    )
    .run(
      fields.itemId ?? ITEM,
      BOT,
      "b".repeat(64),
      `sha256:${(fields.itemId ?? ITEM).slice(6).padEnd(64, "0")}`,
      now,
      fields.expiresAt ?? later,
    );

const decide = (database: DatabaseSync, by: string, status = "confirmed") =>
  database
    .prepare(
      "UPDATE inbox_confirmations SET status = ?, resolved_by = ?, resolved_at = ? WHERE item_id = ?",
    )
    .run(status, by, later, ITEM);

const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

describe(`migration ${String(VERSION)} (bot confirmations)`, () => {
  it("adds the proposal table and a proposer on receipts, and leaves the earlier schema alone", () => {
    const before = migrated(VERSION - 1);
    expect(
      before
        .prepare(
          "SELECT name FROM sqlite_master WHERE name = 'inbox_confirmations'",
        )
        .all(),
    ).toEqual([]);
    applyMigrations(before, VERSION, now);
    expect(
      before.prepare("SELECT count(*) AS n FROM inbox_confirmations").get(),
    ).toEqual({ n: 0 });
    expect(
      before
        .prepare("SELECT name FROM pragma_table_info('command_receipts')")
        .all()
        .map(({ name }) => name),
    ).toContain("proposed_by");
  });

  it("decides a proposal once, by a principal that is not a bot, and never deletes it", () => {
    const database = migrated(VERSION);
    insertProposal(database);
    database
      .prepare(
        `INSERT INTO node_principals(principal_id, kind, name, role, state, token_digest, created_at)
         VALUES (?, 'bot', 'front-desk', 'operator', 'active', ?, ?)`,
      )
      .run("principal_other_bot", `sha256:${"c".repeat(64)}`, now);
    expect(messageOf(() => decide(database, BOT))).toMatch(/CHECK/u);
    expect(messageOf(() => decide(database, "principal_other_bot"))).toMatch(
      /never decides/u,
    );
    decide(database, "actor_local_user");
    expect(
      messageOf(() => decide(database, "actor_local_user", "denied")),
    ).toMatch(/decided once/u);
    expect(
      messageOf(() =>
        database.prepare("DELETE FROM inbox_confirmations").run(),
      ),
    ).toMatch(/never deleted/u);
  });

  it("refuses an expiry that is not after the proposal", () => {
    const database = migrated(VERSION);
    expect(
      messageOf(() => insertProposal(database, { expiresAt: now })),
    ).toMatch(/CHECK/u);
  });
});
