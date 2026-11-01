import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";

import { appendEvent, listAggregateEventsPage } from "./index.js";
import { pruneOldest } from "./retention/index.js";

const start = Date.parse("2026-10-31T10:00:00.000Z");
const at = (second: number): string =>
  new Date(start + second * 1000).toISOString();

const journalWithEvents = (count: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
  Array.from({ length: count }, (_, index) =>
    appendEvent(database, {
      aggregateId: "a",
      aggregateSequence: BigInt(index + 1),
      aggregateType: "session",
      kind: "session.created",
      payloadJson: "{}",
      recordedAt: at(index),
      version: 1,
    }),
  );
  return database;
};

const identity = { aggregateId: "a", aggregateType: "session" };
const hole = (database: DatabaseSync, after: string) =>
  listAggregateEventsPage(database, {
    ...identity,
    afterAggregateSequence: after,
    limit: 10,
  }).oldest;

/** Prunes the events recorded before the given second. */
const pruneBefore = (database: DatabaseSync, second: number): void => {
  pruneOldest(database, {
    cutoffMs: start + second * 1000,
    limit: 1000,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
};

describe("listAggregateEventsPage hole", () => {
  it("reports no hole for a journal that was never pruned", () => {
    const database = journalWithEvents(5);
    expect(hole(database, "0")).toBeUndefined();
    expect(hole(database, "3")).toBeUndefined();
  });

  it("reports no hole for an aggregate that never existed", () => {
    const database = journalWithEvents(1);
    expect(
      listAggregateEventsPage(database, {
        afterAggregateSequence: "0",
        aggregateId: "other",
        aggregateType: "session",
        limit: 10,
      }).oldest,
    ).toBeUndefined();
  });

  it("reports the oldest retained sequence when a partial prune left a hole", () => {
    const database = journalWithEvents(5);
    pruneBefore(database, 2);
    expect(hole(database, "0")).toBe("3");
    expect(hole(database, "1")).toBe("3");
  });

  it("reports no hole for a cursor at or past the retained prefix", () => {
    const database = journalWithEvents(5);
    pruneBefore(database, 2);
    expect(hole(database, "2")).toBeUndefined();
    expect(hole(database, "4")).toBeUndefined();
  });

  it("reports the durable revision plus one when every event is pruned", () => {
    const database = journalWithEvents(3);
    database
      .prepare(
        "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('session', 'a', 3)",
      )
      .run();
    pruneBefore(database, 100);
    expect(hole(database, "0")).toBe("4");
    expect(hole(database, "2")).toBe("4");
    expect(hole(database, "3")).toBeUndefined();
  });
});
