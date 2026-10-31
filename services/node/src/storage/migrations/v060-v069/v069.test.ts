import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../schema/index.js";

const now = "2026-10-30T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertEvent = (
  database: DatabaseSync,
  event: {
    readonly commandId: string;
    readonly recordedAt: string;
    readonly sequence: number;
  },
): void => {
  const { commandId, recordedAt, sequence } = event;
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method,
         request_digest, result_json, event_cursor, created_at,
         actor_id, target_type, target_id)
       VALUES (?, ?, 'm', 'digest', '{}', 0, ?, 'a', 'session', 's1')`,
    )
    .run(commandId, `r_${commandId}`, recordedAt);
  database
    .prepare(
      `INSERT INTO domain_events(aggregate_type, aggregate_id, aggregate_sequence,
         event_type, payload_json, recorded_at, command_id)
       VALUES ('session', 's1', ?, 'session.created', '{}', ?, ?)`,
    )
    .run(sequence, recordedAt, commandId);
};

describe("migration v069 event journal", () => {
  it("keeps sequences and sorts back-filled IDs in sequence order across a clock step back", () => {
    const database = openAt(68);
    insertEvent(database, {
      commandId: "c1",
      recordedAt: "2026-10-01T10:00:00.500Z",
      sequence: 1,
    });
    insertEvent(database, {
      commandId: "c2",
      recordedAt: "2026-10-01T09:00:00.000Z",
      sequence: 2,
    });
    insertEvent(database, {
      commandId: "c3",
      recordedAt: "2026-10-01T11:00:00Z",
      sequence: 3,
    });
    applyMigrations(database, 69, now);

    const rows = database
      .prepare(
        `SELECT global_sequence AS seq, event_id AS id, source, ts_ms AS ms
         FROM domain_events ORDER BY global_sequence`,
      )
      .all()
      .map(({ id, ms, seq, source }) => ({
        id: String(id),
        ms: Number(ms),
        seq: Number(seq),
        source: String(source),
      }));
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.ms)).toEqual([
      Date.parse("2026-10-01T10:00:00.500Z"),
      Date.parse("2026-10-01T09:00:00.000Z"),
      Date.parse("2026-10-01T11:00:00.000Z"),
    ]);
    const ids = rows.map((row) => row.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => /^event_[0-9A-HJKMNP-TV-Z]{26}$/u.test(id))).toBe(
      true,
    );
    expect(rows.every((row) => row.source === "session")).toBe(true);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("carries the autoincrement counter so a deleted tail is not reused", () => {
    const database = openAt(68);
    insertEvent(database, {
      commandId: "c1",
      recordedAt: "2026-10-01T10:00:00.000Z",
      sequence: 1,
    });
    insertEvent(database, {
      commandId: "c2",
      recordedAt: "2026-10-01T10:00:01.000Z",
      sequence: 2,
    });
    database.exec("DELETE FROM domain_events WHERE global_sequence = 2");
    applyMigrations(database, 69, now);
    const meta = database
      .prepare("SELECT epoch, last_event_id AS last FROM event_journal_meta")
      .get() as { epoch: string; last: string };
    expect(meta.epoch).toMatch(/^[a-f0-9]{32}$/u);
    expect(meta.last).toMatch(/^event_/u);
    expect(
      database
        .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'domain_events'")
        .get(),
    ).toEqual({ seq: 2 });
  });

  it("fails closed and names the sequence for an unreadable recorded_at", () => {
    const database = openAt(68);
    insertEvent(database, {
      commandId: "c1",
      recordedAt: "2026-10-01T10:00:00.000Z",
      sequence: 1,
    });
    insertEvent(database, {
      commandId: "c2",
      recordedAt: "yesterday",
      sequence: 2,
    });
    expect(() => {
      applyMigrations(database, 69, now);
    }).toThrow(/row 2 /u);
    expect(
      database
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE name = 'event_journal_meta'",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(
      database.prepare("SELECT count(*) AS n FROM domain_events").get(),
    ).toEqual({ n: 2 });
  });

  it("puts back every index, trigger and view that depends on the journal", () => {
    const database = openAt(68);
    insertEvent(database, {
      commandId: "c1",
      recordedAt: "2026-10-01T10:00:00.000Z",
      sequence: 1,
    });
    database.exec(`
      CREATE INDEX fixture_by_type ON domain_events(event_type);
      CREATE VIEW fixture_view AS SELECT global_sequence FROM domain_events;
      CREATE VIEW fixture_outer AS SELECT global_sequence FROM fixture_view;
      CREATE TABLE fixture_log(n INTEGER);
      CREATE TRIGGER fixture_trigger AFTER INSERT ON domain_events
        BEGIN INSERT INTO fixture_log VALUES (new.global_sequence); END;
    `);
    applyMigrations(database, 69, now);
    const names = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name LIKE 'fixture_%' ORDER BY name",
      )
      .all()
      .map(({ name }) => name);
    expect(names).toEqual([
      "fixture_by_type",
      "fixture_log",
      "fixture_outer",
      "fixture_trigger",
      "fixture_view",
    ]);
    expect(
      database.prepare("SELECT count(*) AS n FROM fixture_view").get(),
    ).toEqual({ n: 1 });
  });

  it("keeps a 64-bit sequence without losing precision", () => {
    const database = openAt(68);
    const sequence = 9_007_199_254_740_993n;
    database
      .prepare(
        `INSERT INTO command_receipts(command_id, receipt_id, method,
           request_digest, result_json, event_cursor, created_at,
           actor_id, target_type, target_id)
         VALUES ('c1', 'r1', 'm', 'd', '{}', 0, ?, 'a', 'session', 's1')`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO domain_events(global_sequence, aggregate_type, aggregate_id,
           aggregate_sequence, event_type, payload_json, recorded_at, command_id)
         VALUES (?, 'session', 's1', 1, 'session.created', '{}', ?, 'c1')`,
      )
      .run(sequence, now);
    applyMigrations(database, 69, now);
    const row = database.prepare(
      "SELECT global_sequence AS seq FROM domain_events",
    );
    row.setReadBigInts(true);
    expect(row.get()).toEqual({ seq: sequence });
  });

  it.each(["2026-02-31T10:00:00.000Z", "2026-10-01T24:00:00.000Z"])(
    "fails closed for the impossible date %s",
    (recordedAt) => {
      const database = openAt(68);
      insertEvent(database, {
        commandId: "c1",
        recordedAt: "2026-10-01T10:00:00.000Z",
        sequence: 1,
      });
      insertEvent(database, { commandId: "c2", recordedAt, sequence: 2 });
      expect(() => {
        applyMigrations(database, 69, now);
      }).toThrow(/row 2 /u);
    },
  );

  it("allows an event without a command", () => {
    const database = openAt(69);
    expect(() =>
      database
        .prepare(
          `INSERT INTO domain_events(event_id, source, event_type, ts_ms, recorded_at,
             aggregate_type, aggregate_id, aggregate_sequence, payload_json)
           VALUES ('event_${"0".repeat(26)}', 'session', 'session.created', 1,
             '2026-10-01T10:00:00.000Z', 'session', 's', 1, '{}')`,
        )
        .run(),
    ).not.toThrow();
  });
});
