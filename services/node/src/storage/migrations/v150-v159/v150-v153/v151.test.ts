import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-12-08T10:00:00.000Z";
const later = "2026-12-09T10:00:00.000Z";
const itemOf = (letter: string) => `inbox_${letter.repeat(32)}`;

const insertProposal = (database: DatabaseSync, itemId: string) =>
  database
    .prepare(
      `INSERT INTO inbox_confirmations(
         item_id, bot_principal_id, operation, input_json, input_digest,
         targets_json, request_digest, status, created_at, expires_at
       ) VALUES (?, 'principal_bot', 'session.archive', '{}', ?, '[]', ?, 'pending', ?, ?)`,
    )
    .run(
      itemId,
      "b".repeat(64),
      `sha256:${itemId.slice(6).padEnd(64, "0")}`,
      now,
      later,
    );

/** Decides the proposal; a field left out stays NULL. */
const decide = (
  database: DatabaseSync,
  itemId: string,
  {
    commandId,
    reason,
    status = "denied",
  }: {
    readonly commandId?: string;
    readonly reason?: string;
    readonly status?: string;
  } = {},
) =>
  database
    .prepare(
      `UPDATE inbox_confirmations SET status = ?, resolved_by = 'actor_local_user',
         resolved_at = ?, decision_reason = ${reason === undefined ? "NULL" : "?"},
         decision_command_id = ${commandId === undefined ? "NULL" : "?"} WHERE item_id = ?`,
    )
    .run(
      status,
      later,
      ...[reason, commandId].filter((value) => value !== undefined),
      itemId,
    );

describe("migration 151 (bot proposal decision reason)", () => {
  it("keeps older proposals as they were and stores a denial's reason and command ID once", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 150, now);
    insertProposal(database, itemOf("a"));
    applyMigrations(database, 151, now);
    expect(
      database
        .prepare(
          "SELECT decision_reason IS NULL AND decision_command_id IS NULL AS empty FROM inbox_confirmations",
        )
        .get(),
    ).toEqual({ empty: 1 });
    // A reason belongs to a denial alone, and a command ID to a decision.
    expect(() => {
      decide(database, itemOf("a"), { reason: "Ran it.", status: "confirmed" });
    }).toThrow(/CHECK constraint/u);
    expect(() => {
      decide(database, itemOf("a"), { reason: "" });
    }).toThrow(/CHECK constraint/u);
    expect(() => {
      decide(database, itemOf("a"), { reason: "x".repeat(1025) });
    }).toThrow(/CHECK constraint/u);
    expect(() =>
      database
        .prepare(
          "UPDATE inbox_confirmations SET decision_command_id = 'command_x' WHERE item_id = ?",
        )
        .run(itemOf("a")),
    ).toThrow(/CHECK constraint|decided once/u);
    decide(database, itemOf("a"), {
      commandId: "command_person_deny",
      reason: "Not now: the docs stay.",
    });
    expect(
      database
        .prepare(
          "SELECT status, decision_reason AS reason, decision_command_id AS commandId FROM inbox_confirmations",
        )
        .get(),
    ).toEqual({
      commandId: "command_person_deny",
      reason: "Not now: the docs stay.",
      status: "denied",
    });
    // A decided proposal never changes again, its reason included.
    expect(() =>
      database
        .prepare(
          "UPDATE inbox_confirmations SET decision_reason = 'Other.' WHERE item_id = ?",
        )
        .run(itemOf("a")),
    ).toThrow(/decided once/u);
    database.close();
  });
});
