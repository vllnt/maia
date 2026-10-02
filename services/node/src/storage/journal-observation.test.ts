import { constants, DatabaseSync } from "node:sqlite";

import {
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_OBSERVATION_QUEUE_BYTES,
  NODE_API_OBSERVATION_QUEUE_RECORDS,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  listEvents,
  listObservationRecords,
  readEventJournalSnapshot,
} from "./journal.js";
import { applyMigrations, LATEST_SCHEMA_VERSION } from "./schema/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-integer.js";

const recordedAt = "2026-09-04T00:00:00.000Z";
const databaseFixture = Effect.acquireRelease(
  Effect.sync(() => new DatabaseSync(":memory:")),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
).pipe(
  Effect.tap((database) =>
    Effect.sync(() => {
      applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
      database
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at, actor_id, target_type, target_id
          ) VALUES ('command_seed', 'receipt_seed', 'session.update', ?, '{}', 0, ?,
            'actor_local', 'session', 'session_one')`,
        )
        .run("0".repeat(64), recordedAt);
    }),
  ),
);

const seedEvents = (database: DatabaseSync, count: number) =>
  Effect.sync(() => {
    const statement = database.prepare(
      `INSERT INTO domain_events(
        global_sequence, aggregate_type, aggregate_id, aggregate_sequence,
        event_type, payload_json, recorded_at, command_id
      ) VALUES (?, 'session', 'session_one', ?, 'session.updated', ?, ?, 'command_seed')`,
    );
    const payload = JSON.stringify({ private: "x".repeat(65_522) });
    expect(Buffer.byteLength(payload)).toBe(65_536);
    Array.from({ length: count }, (_, index) => BigInt(index + 1)).forEach(
      (sequence) => {
        statement.run(sequence, sequence, payload, recordedAt);
      },
    );
  });

const denyPrivateReads = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.setAuthorizer((action, table, column) =>
      action === constants.SQLITE_READ &&
      table === "domain_events" &&
      (column === "payload_json" || column === "command_id")
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
  });

describe("observation journal bounds", () => {
  it("preserves requested order, duplicate and missing identities, and bigint revisions", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          database
            .prepare(
              `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
            VALUES ('session', 'shared', ?), ('project', 'shared', 2)`,
            )
            .run(MAX_SIGNED_SQLITE_INTEGER);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          const project = { aggregateId: "shared", aggregateType: "project" };
          const missing = Array.from({ length: 10 }, (_, index) => ({
            aggregateId: `missing_${String(index)}`,
            aggregateType: "session",
          }));
          const requested = [
            project,
            ...missing,
            { aggregateId: "shared", aggregateType: "session" },
            project,
          ];
          expect(readEventJournalSnapshot(database, requested)).toEqual({
            aggregates: [
              { ...project, revision: "2" },
              ...missing.map((identity) => ({ ...identity, revision: "0" })),
              {
                aggregateId: "shared",
                aggregateType: "session",
                revision: MAX_SIGNED_SQLITE_INTEGER.toString(),
              },
              { ...project, revision: "2" },
            ],
            eventCursor: "0",
            oldestAvailableEventCursor: "0",
          });
          expect(database.isTransaction).toBe(false);
        });
      }).pipe(Effect.scoped),
    ));

  it("reads empty and retained-prefix bounds without selecting private data", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: "0",
            oldestAvailableEventCursor: "0",
          });
        });
        yield* seedEvents(database, 5);
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toMatchObject({
            eventCursor: "5",
            oldestAvailableEventCursor: "1",
          });
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(3n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: "5",
            oldestAvailableEventCursor: "4",
          });
        });
      }).pipe(Effect.scoped),
    ));
});

describe("observation journal metadata pages", () => {
  it("fences each page against retained extrema, including empty results", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 5);
        yield* Effect.sync(() => {
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(3n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(() =>
            listObservationRecords(database, { afterCursor: "2", limit: 2 }),
          ).toThrow(/resubscribe without a cursor/u);
          expect(
            listObservationRecords(database, {
              afterCursor: "3",
              limit: 2,
            }).map((row) => row.eventCursor),
          ).toEqual(["4", "5"]);
          expect(
            listObservationRecords(database, { afterCursor: "5", limit: 2 }),
          ).toEqual([]);
          expect(() =>
            listObservationRecords(database, { afterCursor: "6", limit: 2 }),
          ).toThrow(/no longer covers/u);
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence > ?")
            .run(0n);
          expect(() =>
            listObservationRecords(database, { afterCursor: "5", limit: 2 }),
          ).toThrow(/no longer covers/u);
          // Without a durable floor, a fully pruned journal still looks like an empty origin.
          expect(
            listObservationRecords(database, { afterCursor: "0", limit: 2 }),
          ).toEqual([]);
        });
      }).pipe(Effect.scoped),
    ));

  it("reads bounds and records inside an existing transaction without owning that transaction", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          database.exec("BEGIN");
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(2n);
          expect(() =>
            listObservationRecords(database, { afterCursor: "0", limit: 3 }),
          ).toThrow(/no longer covers/u);
          expect(database.isTransaction).toBe(true);
          database.exec("ROLLBACK");
          expect(
            listObservationRecords(database, {
              afterCursor: "0",
              limit: 3,
            }).map((row) => row.eventCursor),
          ).toEqual(["1", "2", "3"]);
        });
      }).pipe(Effect.scoped),
    ));

  it("does not misrepresent an interior hole as a retained-prefix floor", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence = ?")
            .run(2n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          // Extrema cannot distinguish allocation gaps from deleted interior records.
          expect(
            listObservationRecords(database, {
              afterCursor: "0",
              limit: 3,
            }).map((row) => row.eventCursor),
          ).toEqual(["1", "3"]);
          expect(readEventJournalSnapshot(database, [])).toMatchObject({
            eventCursor: "3",
            oldestAvailableEventCursor: "1",
          });
        });
      }).pipe(Effect.scoped),
    ));
  it("never selects private payload or command columns and bounds the retained page", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, MAX_NODE_API_OBSERVATION_BATCH_RECORDS + 1);
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(() =>
            listEvents(database, { afterCursor: "0", limit: 1 }),
          ).toThrow(/prohibited/u);
          const records = listObservationRecords(database, {
            afterCursor: "0",
            limit: MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
          });
          expect(records).toHaveLength(MAX_NODE_API_OBSERVATION_BATCH_RECORDS);
          expect(records.length).toBeLessThanOrEqual(
            NODE_API_OBSERVATION_QUEUE_RECORDS,
          );
          expect(Buffer.byteLength(JSON.stringify(records))).toBeLessThan(
            NODE_API_OBSERVATION_QUEUE_BYTES,
          );
          expect(records[0]).toEqual({
            aggregateId: "session_one",
            aggregateRevision: "1",
            aggregateType: "session",
            eventCursor: "1",
            eventType: "session.updated",
            recordedAt,
            schemaVersion: "maia.node-observation/v1",
          });
          expect(JSON.stringify(records)).not.toContain("private");
          expect(JSON.stringify(records)).not.toContain("command_");
        });
      }).pipe(Effect.scoped),
    ));

  it("pages strictly after the cursor without changing the full journal reader", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          const page = listObservationRecords(database, {
            afterCursor: "1",
            limit: 1,
          });
          expect(page.map((record) => record.eventCursor)).toEqual(["2"]);
          expect(
            listObservationRecords(database, {
              afterCursor: "2",
              limit: 2,
            }).map((record) => record.eventCursor),
          ).toEqual(["3"]);
          expect(
            listObservationRecords(database, { afterCursor: "3", limit: 1 }),
          ).toEqual([]);
          const full = listEvents(database, { afterCursor: "1", limit: 1 });
          expect(full[0]?.commandId).toBe("command_seed");
          expect(full[0]?.payloadJson).toContain("private");
        });
      }).pipe(Effect.scoped),
    ));

  it("preserves bigint cursor and revision identity beyond Number precision", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          database
            .prepare(
              `INSERT INTO domain_events(
                global_sequence, aggregate_type, aggregate_id, aggregate_sequence,
                event_type, payload_json, recorded_at, command_id
              ) VALUES (?, 'session', 'session_one', ?, 'session.updated', '{}', ?, 'command_seed')`,
            )
            .run(
              MAX_SIGNED_SQLITE_INTEGER,
              MAX_SIGNED_SQLITE_INTEGER,
              recordedAt,
            );
          expect(() =>
            listObservationRecords(database, {
              afterCursor: (MAX_SIGNED_SQLITE_INTEGER - 2n).toString(),
              limit: 1,
            }),
          ).toThrow(/no longer covers/u);
          const records = listObservationRecords(database, {
            afterCursor: (MAX_SIGNED_SQLITE_INTEGER - 1n).toString(),
            limit: 1,
          });
          expect(records[0]).toMatchObject({
            aggregateRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
            eventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
          });
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
            oldestAvailableEventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
          });
          expect(
            listObservationRecords(database, {
              afterCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
              limit: 1,
            }),
          ).toEqual([]);
        });
      }).pipe(Effect.scoped),
    ));

  it.each([
    { afterCursor: "0", limit: 0 },
    { afterCursor: "0", limit: MAX_NODE_API_OBSERVATION_BATCH_RECORDS + 1 },
    { afterCursor: "0", limit: 1.5 },
    { afterCursor: "0", limit: Number.NaN },
    { afterCursor: "01", limit: 1 },
    { afterCursor: "-1", limit: 1 },
  ])("rejects an invalid cursor or limit: $afterCursor / $limit", (input) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          expect(() => listObservationRecords(database, input)).toThrow(
            /invalid/u,
          );
        });
      }).pipe(Effect.scoped),
    ),
  );
});
