import { constants, type DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { appendEvent } from "../../events/index.js";
import { makeMigratedTestDatabase } from "../database/index.js";

import { isPrivateJournalRead } from "./journal-private-reads.js";

type AuthorizerCall = Parameters<typeof isPrivateJournalRead>[0];

const recordedAt = "2026-09-04T00:00:00.000Z";

const journalWithOneEvent = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(recordedAt);
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES ('command_seed', 'receipt_seed', 'session.update', ?, '{}', 0, ?,
        'actor_local', 'session', 'session_one')`,
    )
    .run("0".repeat(64), recordedAt);
  appendEvent(database, {
    aggregateId: "session_one",
    aggregateSequence: 1n,
    aggregateType: "session",
    commandId: "command_seed",
    kind: "session.renamed",
    payloadJson: JSON.stringify({ private: "payload" }),
    recordedAt,
    version: 1,
  });
  return database;
};

const denyPrivateReads = (database: DatabaseSync): DatabaseSync => {
  database.setAuthorizer((...arguments_) =>
    isPrivateJournalRead(arguments_)
      ? constants.SQLITE_DENY
      : constants.SQLITE_OK,
  );
  return database;
};

const journalCounters = (database: DatabaseSync): unknown =>
  database
    .prepare(
      "SELECT row_count AS rowCount, payload_bytes AS payloadBytes FROM event_journal_meta",
    )
    .get();

const call = (
  action: number,
  table: string,
  column?: string,
): AuthorizerCall => [action, table, column, "main", undefined];

describe("isPrivateJournalRead", () => {
  it("denies a top-level read of the event payload and of the command id", () => {
    const database = denyPrivateReads(journalWithOneEvent());

    expect(() =>
      database.prepare("SELECT payload_json FROM domain_events").all(),
    ).toThrow(/domain_events\.payload_json is prohibited/u);
    expect(() =>
      database.prepare("SELECT command_id FROM domain_events").all(),
    ).toThrow(/domain_events\.command_id is prohibited/u);
  });

  it("allows a read of the other journal columns", () => {
    const database = denyPrivateReads(journalWithOneEvent());

    expect(
      database
        .prepare(
          "SELECT global_sequence AS globalSequence, aggregate_id AS aggregateId FROM domain_events",
        )
        .all(),
    ).toEqual([{ aggregateId: "session_one", globalSequence: 1 }]);
  });

  it("lets the delete trigger read the payload to keep the byte counters", () => {
    const database = denyPrivateReads(journalWithOneEvent());
    expect(journalCounters(database)).toMatchObject({ rowCount: 1 });

    database.prepare("DELETE FROM domain_events").run();

    expect(journalCounters(database)).toEqual({ payloadBytes: 0, rowCount: 0 });
  });

  it("ignores every action but a read", () => {
    expect(
      isPrivateJournalRead(
        call(constants.SQLITE_UPDATE, "domain_events", "payload_json"),
      ),
    ).toBe(false);
    expect(
      isPrivateJournalRead(call(constants.SQLITE_INSERT, "domain_events")),
    ).toBe(false);
  });

  it("ignores a read of the same column on another table", () => {
    expect(
      isPrivateJournalRead(
        call(constants.SQLITE_READ, "command_receipts", "command_id"),
      ),
    ).toBe(false);
  });

  it("guards the caller's column list instead of the default one", () => {
    expect(
      isPrivateJournalRead(
        call(constants.SQLITE_READ, "domain_events", "aggregate_id"),
        ["aggregate_id"],
      ),
    ).toBe(true);
    expect(
      isPrivateJournalRead(
        call(constants.SQLITE_READ, "domain_events", "payload_json"),
        ["aggregate_id"],
      ),
    ).toBe(false);
  });
});
