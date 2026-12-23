import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { appendEvent } from "../../../../events/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../schema/index.js";

import { migrationSeventyFourSql } from "./v074.js";

const now = "2026-10-31T10:00:00.000Z";

const openAt = (version: number, path = ":memory:"): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const append = (
  database: DatabaseSync,
  [aggregate, sequence, recordedAt = now]: readonly [string, number, string?],
  payload: Record<string, unknown> = {},
): string =>
  appendEvent(database, {
    aggregateId: aggregate,
    aggregateSequence: BigInt(sequence),
    aggregateType: "session",
    kind: "session.created",
    payloadJson: JSON.stringify(payload),
    recordedAt,
    version: 1,
  }).id;

const counters = (database: DatabaseSync) => {
  const row = database
    .prepare("SELECT row_count, payload_bytes FROM event_journal_meta")
    .get();
  return { bytes: Number(row?.payload_bytes), rows: Number(row?.row_count) };
};

/** A recount in JavaScript, independent of the SQL under test. */
const recount = (database: DatabaseSync) => {
  const payloads = database
    .prepare("SELECT payload_json FROM domain_events")
    .all()
    .map((row) => String(row.payload_json));
  return {
    bytes: payloads.reduce(
      (total, payload) => total + Buffer.byteLength(payload, "utf8"),
      0,
    ),
    rows: payloads.length,
  };
};

const seed = (database: DatabaseSync): void => {
  append(database, ["a", 1], { note: "plain" });
  append(database, ["a", 2], { note: "héllo ✓ 日本語 🚀" });
  append(database, ["b", 1], { note: "日本語".repeat(20) });
  append(database, ["c", 1]);
  append(database, ["b", 2], { note: "é" });
};

describe("migration 74, journal counters", () => {
  it("back-fills the counters to a recount, multi-byte payloads included", () => {
    const database = openAt(73);
    seed(database);
    const expected = recount(database);
    expect(expected.bytes).toBeGreaterThan(expected.rows * 2);
    applyMigrations(database, 74, now);
    expect(counters(database)).toEqual(expected);
    // Characters differ from bytes: a length() over text would undercount.
    const characters = Number(
      database
        .prepare("SELECT sum(length(payload_json)) AS n FROM domain_events")
        .get()?.n,
    );
    expect(characters).toBeLessThan(expected.bytes);
  });

  it("starts at zero on an empty journal and on a fresh database", () => {
    const empty = openAt(73);
    applyMigrations(empty, 74, now);
    expect(counters(empty)).toEqual({ bytes: 0, rows: 0 });
    const fresh = openAt(LATEST_SCHEMA_VERSION);
    expect(counters(fresh)).toEqual({ bytes: 0, rows: 0 });
    append(fresh, ["a", 1], { note: "日本" });
    expect(counters(fresh)).toEqual(recount(fresh));
  });

  it("applies once: a second run of the registry changes nothing", () => {
    const database = openAt(73);
    seed(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, now);
    const first = counters(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, now);
    expect(counters(database)).toEqual(first);
    expect(first).toEqual(recount(database));
  });

  it("rolls back whole when the migration fails part way", () => {
    const database = openAt(73);
    seed(database);
    database.exec("BEGIN");
    expect(() => {
      database.exec(`${migrationSeventyFourSql}\nSELECT * FROM missing_table;`);
    }).toThrow();
    database.exec("ROLLBACK");
    expect(
      database.prepare("PRAGMA table_info(event_journal_meta)").all(),
    ).toHaveLength(4);
    applyMigrations(database, 74, now);
    expect(counters(database)).toEqual(recount(database));
  });

  it("follows appends in autocommit and in a transaction", () => {
    const database = openAt(LATEST_SCHEMA_VERSION);
    seed(database);
    expect(counters(database)).toEqual(recount(database));
    database.exec("BEGIN IMMEDIATE");
    append(database, ["d", 1], { note: "ü".repeat(10) });
    expect(counters(database)).toEqual(recount(database));
    database.exec("COMMIT");
    expect(counters(database)).toEqual(recount(database));
    expect(counters(database).rows).toBe(6);
  });

  it("follows deletes, including a delete of several aggregates", () => {
    const database = openAt(LATEST_SCHEMA_VERSION);
    seed(database);
    database.exec(
      "DELETE FROM domain_events WHERE aggregate_id IN ('a', 'c') AND aggregate_sequence = 1",
    );
    expect(counters(database)).toEqual(recount(database));
    expect(counters(database).rows).toBe(3);
    database.exec("DELETE FROM domain_events");
    expect(counters(database)).toEqual({ bytes: 0, rows: 0 });
  });

  it("rolls the counters back with the row", () => {
    const database = openAt(LATEST_SCHEMA_VERSION);
    seed(database);
    const before = counters(database);
    database.exec("BEGIN IMMEDIATE");
    append(database, ["d", 1], { note: "日本語" });
    database.exec("ROLLBACK");
    expect(counters(database)).toEqual(before);
    database.exec("BEGIN IMMEDIATE");
    database.exec("DELETE FROM domain_events WHERE aggregate_id = 'b'");
    expect(counters(database).rows).toBe(3);
    database.exec("ROLLBACK");
    expect(counters(database)).toEqual(before);
    expect(before).toEqual(recount(database));
  });

  it("keeps last_event_id rising when every row is deleted and the clock steps back", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-v074-"));
    const path = join(directory, "node.sqlite");
    try {
      const first = openAt(LATEST_SCHEMA_VERSION, path);
      const issued = [
        append(first, ["a", 1, "2026-10-31T10:00:00.000Z"]),
        append(first, ["a", 2, "2026-10-31T10:00:01.000Z"]),
      ];
      first.exec("DELETE FROM domain_events");
      const watermark = first
        .prepare("SELECT last_event_id FROM event_journal_meta")
        .get()?.last_event_id;
      expect(watermark).toBe(issued[1]);
      first.close();
      const second = openAt(LATEST_SCHEMA_VERSION, path);
      const next = append(second, ["a", 3, "2026-10-31T09:00:00.000Z"]);
      issued.forEach((id) => {
        expect(next > id).toBe(true);
      });
      second.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("never lowers last_event_id when an older row is deleted", () => {
    const database = openAt(LATEST_SCHEMA_VERSION);
    const older = append(database, ["a", 1]);
    const newer = append(database, ["a", 2]);
    database.exec("DELETE FROM domain_events WHERE aggregate_sequence = 2");
    database.exec("DELETE FROM domain_events WHERE aggregate_sequence = 1");
    expect(older < newer).toBe(true);
    expect(
      database.prepare("SELECT last_event_id FROM event_journal_meta").get()
        ?.last_event_id,
    ).toBe(newer);
  });
});
