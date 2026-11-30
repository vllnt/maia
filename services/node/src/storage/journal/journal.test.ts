import { createHash } from "node:crypto";
import { constants, DatabaseSync } from "node:sqlite";

import {
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_OBSERVATION_QUEUE_BYTES,
  NODE_API_OBSERVATION_QUEUE_RECORDS,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  appendEvent,
  listAggregateEvents,
  listObservationRecords,
  readEventJournalSnapshot,
} from "../../events/index.js";
import { makeMigratedTestDatabase } from "../../testing/database.js";
import { isPrivateJournalRead } from "../../testing/journal-private-reads.js";
import { applyMigrations, LATEST_SCHEMA_VERSION } from "../schema/index.js";

import {
  appendFollowUpEventWithMutation,
  commitCommand,
  commitCommandWithMutation,
  commitCommandWithReceiptMutation,
} from "./journal.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-integer.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makeSaturatedJournalDatabase = (): DatabaseSync => {
  const database = makeMigratedTestDatabase("2026-08-12T00:00:00.000Z");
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
  eventType: "terminal.create.recorded",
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

describe("journal command identifier reuse", () => {
  const first = {
    ...saturatedCommand("command_reused"),
    aggregateId: "terminal_reused",
    expectedRevision: 0n,
    targetId: "terminal_reused",
  };
  const commandRows = (database: DatabaseSync) => ({
    events: database
      .prepare(
        "SELECT COUNT(*) AS count FROM domain_events WHERE command_id = ?",
      )
      .get(first.commandId),
    receipts: database
      .prepare(
        "SELECT actor_id AS actorId, method FROM command_receipts WHERE command_id = ?",
      )
      .all(first.commandId),
  });

  it.each([
    ["another actor", { actorId: "actor_other" }],
    ["another method", { method: "terminal.other" }],
  ])(
    "refuses the same command ID and digest from %s and writes nothing",
    (_case, change) => {
      const database = makeMigratedTestDatabase("2026-08-12T00:00:00.000Z");
      commitCommand(database, first, "2026-08-12T00:00:00.000Z");
      let mutated = false;
      expect(() =>
        commitCommandWithMutation({
          database,
          input: { ...first, ...change, expectedRevision: 1n },
          mutate: () => {
            mutated = true;
          },
          recordedAt: "2026-08-12T00:00:01.000Z",
        }),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
      expect(mutated).toBe(false);
      expect(commandRows(database)).toEqual({
        events: { count: 1 },
        receipts: [{ actorId: first.actorId, method: first.method }],
      });
      database.close();
    },
  );
});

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
          eventType: "terminal.create.recorded",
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

const followUpNested = (
  database: DatabaseSync,
  input: { readonly expectedRevision: bigint; readonly mutate: () => void },
) =>
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: "terminal_nested",
      aggregateType: "terminal",
      commandId: "command_nested",
      eventPayloadJson: "{}",
      eventType: "terminal.create.recorded",
      expectedRevision: input.expectedRevision,
    },
    mutate: input.mutate,
    recordedAt: "2026-08-12T00:00:00.000Z",
  });

const rowsFor = (database: DatabaseSync, sql: string) =>
  database.prepare(sql).all();

describe("journal follow-up events inside an open transaction", () => {
  it("joins the caller's transaction and undoes only its own failed writes", () => {
    const database = makeMigratedTestDatabase("2026-08-12T00:00:00.000Z");
    let mutations = 0;
    const countMutation = () => {
      mutations += 1;
    };
    commitCommandWithMutation({
      database,
      input: {
        ...saturatedCommand("command_nested"),
        aggregateId: "terminal_nested",
        expectedRevision: 0n,
        targetId: "terminal_nested",
      },
      mutate: countMutation,
      recordedAt: "2026-08-12T00:00:00.000Z",
    });
    database.exec("BEGIN IMMEDIATE");
    expect(
      followUpNested(database, { expectedRevision: 1n, mutate: countMutation })
        .aggregateRevision,
    ).toBe("2");
    expect(mutations).toBe(2);
    expect(() =>
      followUpNested(database, {
        expectedRevision: 2n,
        mutate: () => {
          database.exec(
            "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('terminal', 'terminal_marker', 1)",
          );
          throw new Error("mutation failed");
        },
      }),
    ).toThrow("mutation failed");
    expect(database.isTransaction).toBe(true);
    expect(
      rowsFor(
        database,
        "SELECT 1 FROM aggregate_revisions WHERE aggregate_id = 'terminal_marker'",
      ),
    ).toEqual([]);
    const events =
      "SELECT 1 FROM domain_events WHERE aggregate_id = 'terminal_nested'";
    expect(rowsFor(database, events)).toHaveLength(2);
    database.exec("ROLLBACK");
    expect(rowsFor(database, events)).toHaveLength(1);
    database.close();
  });
});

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

/** Appends one event at an exact journal sequence by moving the autoincrement counter first. */
const appendAtSequence = (
  database: DatabaseSync,
  sequence: bigint,
  payloadJson: string,
): void => {
  const moved = database
    .prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'domain_events'")
    .run(sequence - 1n);
  if (moved.changes === 0) {
    database
      .prepare(
        "INSERT INTO sqlite_sequence(name, seq) VALUES ('domain_events', ?)",
      )
      .run(sequence - 1n);
  }
  appendEvent(database, {
    aggregateId: "session_one",
    aggregateSequence: sequence,
    aggregateType: "session",
    commandId: "command_seed",
    kind: "session.renamed",
    payloadJson,
    recordedAt,
    version: 1,
  });
};

const denyPrivateReads = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.setAuthorizer((...arguments_) =>
      isPrivateJournalRead(arguments_)
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
  });

const seedEvents = (database: DatabaseSync, count: number) =>
  Effect.sync(() => {
    const payload = JSON.stringify({ private: "x".repeat(65_522) });
    expect(Buffer.byteLength(payload)).toBe(65_536);
    Array.from({ length: count }, (_, index) => BigInt(index + 1)).forEach(
      (sequence) => {
        appendAtSequence(database, sequence, payload);
      },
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
            oldestAvailableEventCursor: "1",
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
            oldestAvailableEventCursor: "1",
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
          // A fully pruned journal keeps its head: oldest = head + 1.
          expect(
            listObservationRecords(database, { afterCursor: "5", limit: 2 }),
          ).toEqual([]);
          expect(() =>
            listObservationRecords(database, { afterCursor: "0", limit: 2 }),
          ).toThrow(/no longer covers/u);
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
            listAggregateEvents(database, {
              afterAggregateSequence: "0",
              aggregateId: "session_one",
              aggregateType: "session",
              limit: 1,
            }),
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
            eventType: "session.renamed",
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
          const full = listAggregateEvents(database, {
            afterAggregateSequence: "1",
            aggregateId: "session_one",
            aggregateType: "session",
            limit: 1,
          });
          expect(full[0]?.commandId).toBe("command_seed");
          expect(full[0]?.payloadJson).toContain("private");
        });
      }).pipe(Effect.scoped),
    ));

  it("reads a page that holds an event no command caused", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          appendAtSequence(database, 1n, "{}");
          appendEvent(database, {
            aggregateId: "session_one",
            aggregateSequence: 2n,
            aggregateType: "session",
            kind: "session.renamed",
            payloadJson: "{}",
            recordedAt,
            version: 1,
          });
          const page = listAggregateEvents(database, {
            afterAggregateSequence: "0",
            aggregateId: "session_one",
            aggregateType: "session",
            limit: 10,
          });
          expect(page.map((event) => event.commandId)).toEqual([
            "command_seed",
            undefined,
          ]);
        });
      }).pipe(Effect.scoped),
    ));

  it("preserves bigint cursor and revision identity beyond Number precision", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          appendAtSequence(database, MAX_SIGNED_SQLITE_INTEGER, "{}");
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
