import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  appendFollowUpEventWithMutation,
  commitCommandWithMutation,
  commitCommandWithReceiptMutation,
} from "./journal.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "./migrations.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-integer.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makeSaturatedJournalDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-08-12T00:00:00.000Z");
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('terminal', 'terminal_saturated', ?)`,
    )
    .run(MAX_SIGNED_SQLITE_INTEGER);
  return database;
};

const saturatedCommand = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateId: "terminal_saturated",
  aggregateType: "terminal",
  commandId,
  eventPayloadJson: "{}",
  eventType: "terminal.test.recorded",
  expectedRevision: MAX_SIGNED_SQLITE_INTEGER,
  method: "terminal.test",
  requestDigest: digest(commandId),
  resultJson: "{}",
  targetId: "terminal_saturated",
  targetType: "terminal",
});

const expectNoCommandWrites = (
  database: DatabaseSync,
  commandId: string,
): void => {
  expect(
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(commandId),
  ).toBeUndefined();
  expect(
    database
      .prepare("SELECT 1 FROM domain_events WHERE command_id = ?")
      .get(commandId),
  ).toBeUndefined();
};

describe("journal signed SQLite revision admission", () => {
  it("rolls back receipt mutation when the aggregate revision is exhausted", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;

    expect(() =>
      commitCommandWithReceiptMutation({
        database,
        input: saturatedCommand("command_saturated"),
        mutateAfterReceipt: () => {
          mutated = true;
        },
        receiptId: "receipt_saturated",
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);

    expect(mutated).toBe(false);
    expectNoCommandWrites(database, "command_saturated");
    const statement = database.prepare(
      `SELECT revision FROM aggregate_revisions
       WHERE aggregate_type = 'terminal' AND aggregate_id = 'terminal_saturated'`,
    );
    statement.setReadBigInts(true);
    expect((statement.get() as { readonly revision: bigint }).revision).toBe(
      MAX_SIGNED_SQLITE_INTEGER,
    );
    database.close();
  });

  it("does not enter an ordinary mutation before checked revision admission", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;
    const commandId = "command_ordinary_saturated";
    expect(() =>
      commitCommandWithMutation({
        database,
        input: saturatedCommand(commandId),
        mutate: () => {
          mutated = true;
        },
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);
    expect(mutated).toBe(false);
    expectNoCommandWrites(database, commandId);
    database.close();
  });

  it("does not enter a follow-up mutation before checked revision admission", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;
    const commandId = "command_follow_up_saturated";
    expect(() =>
      appendFollowUpEventWithMutation({
        database,
        event: {
          aggregateId: "terminal_saturated",
          aggregateType: "terminal",
          commandId,
          eventPayloadJson: "{}",
          eventType: "terminal.test.follow-up",
          expectedRevision: MAX_SIGNED_SQLITE_INTEGER,
        },
        mutate: () => {
          mutated = true;
        },
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);
    expect(mutated).toBe(false);
    expectNoCommandWrites(database, commandId);
    database.close();
  });
});
