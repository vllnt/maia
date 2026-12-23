import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { appendEvent } from "../../../../events/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-31T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const receipt = (
  database: DatabaseSync,
  id: string,
  point: { readonly cursor: number; readonly target?: string },
): void => {
  const { cursor, target = "session" } = point;
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'm', 'd', '{}', ?, ?, 'a', ?, 's1')`,
    )
    .run(id, `receipt_${id}`, cursor, now, target);
};

type Revisions = readonly (readonly [unknown, unknown])[];

const revisions = (database: DatabaseSync, column: string): Revisions =>
  database
    .prepare(
      `SELECT command_id AS id, ${column} AS revision FROM command_receipts ORDER BY command_id`,
    )
    .all()
    .map(({ id, revision }) => [id, revision] as const);

describe("migration 72, the receipt aggregate revision", () => {
  it("gives each existing receipt the revision its event had", () => {
    const database = openAt(71);
    [1n, 2n, 3n].forEach((aggregateSequence) => {
      appendEvent(database, {
        aggregateId: "s1",
        aggregateSequence,
        aggregateType: "session",
        kind: "session.created",
        payloadJson: "{}",
        recordedAt: now,
        version: 1,
      });
    });
    ["c1", "c2", "c3", "c4"].forEach((id, index) => {
      receipt(database, id, { cursor: index + 1 });
    });
    const before = revisions(
      database,
      `(SELECT aggregate_sequence FROM domain_events
        WHERE global_sequence = command_receipts.event_cursor)`,
    );
    applyMigrations(database, 72, now);
    // The receipt whose event never existed keeps 0, as before its event.
    expect(revisions(database, "aggregate_revision")).toEqual(
      before.map(([id, revision]) => [id, revision ?? 0] as const),
    );
    expect(before).toContainEqual(["c3", 3]);
    applyMigrations(database, 72, now);
    expect(revisions(database, "aggregate_revision")[2]).toEqual(["c3", 3]);
  });

  it("takes the aggregate sequence, not the global one, across interleaved aggregates", () => {
    const database = openAt(71);
    const append = (aggregateId: string, aggregateType: string, seq: bigint) =>
      appendEvent(database, {
        aggregateId,
        aggregateSequence: seq,
        aggregateType,
        kind: "session.created",
        payloadJson: "{}",
        recordedAt: now,
        version: 1,
      });
    // Global sequences 1 to 4: the terminal's first event follows a Session's.
    append("s1", "session", 1n);
    append("t1", "terminal", 1n);
    append("s1", "session", 2n);
    append("t1", "terminal", 2n);
    receipt(database, "c_first_terminal", { cursor: 2, target: "terminal" });
    receipt(database, "c_second_session", { cursor: 3 });
    // An idempotent receipt shares the cursor of the receipt it repeats.
    receipt(database, "c_idempotent", { cursor: 3 });
    // A terminal recovery receipt points at its outcome-unknown event.
    receipt(database, "c_recovery", { cursor: 4, target: "terminal" });
    applyMigrations(database, 72, now);
    expect(revisions(database, "aggregate_revision")).toEqual([
      ["c_first_terminal", 1],
      ["c_idempotent", 2],
      ["c_recovery", 2],
      ["c_second_session", 2],
    ]);
  });

  it("starts a new database with the column at 0 and refuses a negative revision", () => {
    const database = openAt(72);
    receipt(database, "c1", { cursor: 0 });
    expect(revisions(database, "aggregate_revision")).toEqual([["c1", 0]]);
    expect(() => {
      database.exec("UPDATE command_receipts SET aggregate_revision = -1");
    }).toThrow(/CHECK/u);
  });
});
