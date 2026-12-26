import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import {
  eventsReadResultSchema,
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  nodeApiObservationFrameSchema,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  sqlitePolicy,
} from "../../storage/schema/index.js";
import { makeMigratedTestDatabase } from "../../testing/database/index.js";
import { appendEvent } from "../index.js";
import { listObservationRecords, readEventJournalSnapshot } from "../index.js";
import { readEvents } from "../index.js";

import {
  checkpointPassive,
  checkpointTruncateWithoutWaiting,
} from "./checkpoint.js";
import { type PruneInput, pruneOldest } from "./prune.js";
import { rowOverheadBytes } from "./row-overhead.js";

const start = Date.parse("2026-10-31T10:00:00.000Z");
const at = (second: number): string =>
  new Date(start + second * 1000).toISOString();
const openJournal = (path = ":memory:"): DatabaseSync => {
  if (path === ":memory:") return makeMigratedTestDatabase(at(0));
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
  return database;
};

let counter = 0;
/** Appends one event recorded at `second`, with a payload of `bytes` bytes. */
const append = (database: DatabaseSync, second: number, bytes = 20): string => {
  counter += 1;
  const filler = "x".repeat(Math.max(0, bytes - '{"p":""}'.length));
  return appendEvent(database, {
    aggregateId: "a",
    aggregateSequence: BigInt(counter),
    aggregateType: "session",
    kind: "session.created",
    payloadJson: JSON.stringify({ p: filler }),
    recordedAt: at(second),
    version: 1,
  }).id;
};

const rows = (database: DatabaseSync): number[] =>
  database
    .prepare("SELECT global_sequence AS seq FROM domain_events ORDER BY 1")
    .all()
    .map((row) => Number(row.seq));

const meta = (database: DatabaseSync) => {
  const row = database
    .prepare("SELECT row_count, payload_bytes FROM event_journal_meta")
    .get();
  return { bytes: Number(row?.payload_bytes), rows: Number(row?.row_count) };
};

const recount = (database: DatabaseSync) => {
  const row = database
    .prepare(
      "SELECT count(*) AS n, coalesce(sum(length(CAST(payload_json AS BLOB))), 0) AS b FROM domain_events",
    )
    .get();
  return { bytes: Number(row?.b), rows: Number(row?.n) };
};

/** True when the sequences form one unbroken run. */
const contiguous = (kept: readonly number[]): boolean => {
  const [first = 0] = kept;
  return kept.every((seq, index) => seq === first + index);
};

const withFile = (run: (path: string) => void): void => {
  const directory = mkdtempSync(join(tmpdir(), "maia-checkpoint-"));
  try {
    run(join(directory, "node.sqlite"));
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** Not the policy value: the helper must restore what the connection had. */
const INCOMING_TIMEOUT = 2345;

const timeout = (database: DatabaseSync): number =>
  Number(database.prepare("PRAGMA busy_timeout").get()?.timeout);

const noLimit = { cutoffMs: 0, limit: 1000, maxBytes: Number.MAX_SAFE_INTEGER };
/** A caller step that refuses, so the batch must roll back. */
const refuse = () => {
  throw new Error("not ready");
};
const total = (database: DatabaseSync): number =>
  database.prepare("SELECT total_changes() AS n").get()?.n as number;

describe("pruneOldest selection", () => {
  it("deletes the expired prefix and stops at the first fresh row", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4].forEach((second) => append(database, second));
    const result = pruneOldest(database, {
      ...noLimit,
      cutoffMs: start + 2500,
    });
    expect(result).toEqual({ bySize: false, deleted: 3, more: false });
    expect(rows(database)).toEqual([4, 5]);
  });

  it("lets its caller catch up first, in the batch's transaction, with the last sequence it deletes", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4].forEach((second) => append(database, second));
    const seen: (readonly [bigint, number])[] = [];
    const record = (through: bigint) => {
      seen.push([through, rows(database).length]);
    };
    pruneOldest(
      database,
      { ...noLimit, cutoffMs: start + 2500 },
      {
        beforeDelete: record,
      },
    );
    pruneOldest(database, noLimit, { beforeDelete: record });
    expect(seen).toEqual([[3n, 5]]);
    expect(() =>
      pruneOldest(
        database,
        { ...noLimit, cutoffMs: start + 10_000 },
        {
          beforeDelete: refuse,
        },
      ),
    ).toThrow("not ready");
    expect(rows(database)).toEqual([4, 5]);
  });

  it("keeps an expired row behind a fresher one after a backward clock step", () => {
    const database = openJournal();
    [0, 1, 100, 2, 3].forEach((second) => append(database, second));
    pruneOldest(database, { ...noLimit, cutoffMs: start + 10_000 });
    expect(rows(database)).toEqual([3, 4, 5]);
    expect(contiguous(rows(database))).toBe(true);
  });

  it("prunes by size until the logical size fits, at the exact boundary", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4, 5].forEach((second) => append(database, second, 100));
    const each = 100 + rowOverheadBytes;
    const fresh = { cutoffMs: 0, limit: 1000 };
    expect(
      pruneOldest(database, { ...fresh, maxBytes: 4 * each }).deleted,
    ).toBe(2);
    expect(rows(database)).toEqual([3, 4, 5, 6]);
    expect(
      pruneOldest(database, { ...fresh, maxBytes: 3 * each - 1 }).deleted,
    ).toBe(2);
    expect(rows(database)).toEqual([5, 6]);
    expect(pruneOldest(database, { ...fresh, maxBytes: 0 }).deleted).toBe(2);
    expect(rows(database)).toEqual([]);
  });

  it("ignores age while over the size limit and size while within it", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4, 5].forEach((second) => append(database, second, 100));
    const each = 100 + rowOverheadBytes;
    // Every row has expired, but the size limit decides the count that go.
    const bySize = pruneOldest(database, {
      cutoffMs: start + 60_000,
      limit: 1000,
      maxBytes: 3 * each,
    });
    expect(bySize).toEqual({ bySize: true, deleted: 3, more: false });
    expect(rows(database)).toEqual([4, 5, 6]);
    // Within the limit, the expired rows go and nothing else.
    const byAge = pruneOldest(database, {
      cutoffMs: start + 4500,
      limit: 1000,
      maxBytes: 10 * each,
    });
    expect(byAge).toEqual({ bySize: false, deleted: 2, more: false });
    expect(rows(database)).toEqual([6]);
  });

  it("caps a batch at the limit and continues where it stopped", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4].forEach((second) => append(database, second));
    const input = { ...noLimit, cutoffMs: start + 60_000, limit: 2 };
    expect(pruneOldest(database, input)).toEqual({
      bySize: false,
      deleted: 2,
      more: true,
    });
    expect(pruneOldest(database, input)).toEqual({
      bySize: false,
      deleted: 2,
      more: true,
    });
    expect(pruneOldest(database, input)).toEqual({
      bySize: false,
      deleted: 1,
      more: false,
    });
    expect(rows(database)).toEqual([]);
  });

  it("reports no more work when the limit ends exactly at the prefix", () => {
    const database = openJournal();
    [0, 1, 2].forEach((second) => append(database, second));
    expect(
      pruneOldest(database, { ...noLimit, cutoffMs: start + 1500, limit: 2 }),
    ).toEqual({ bySize: false, deleted: 2, more: false });
  });

  it("writes nothing when both limits hold or the journal is empty", () => {
    const database = openJournal();
    expect(pruneOldest(database, noLimit)).toEqual({
      bySize: false,
      deleted: 0,
      more: false,
    });
    [0, 1].forEach((second) => append(database, second));
    const before = total(database);
    expect(pruneOldest(database, noLimit)).toEqual({
      bySize: false,
      deleted: 0,
      more: false,
    });
    expect(total(database)).toBe(before);
  });

  it("refuses limits that are not whole non-negative numbers", () => {
    const database = openJournal();
    [
      { ...noLimit, limit: 0 },
      { ...noLimit, limit: 1.5 },
      { ...noLimit, maxBytes: -1 },
      { ...noLimit, cutoffMs: Number.NaN },
    ].forEach((input) => {
      expect(() => pruneOldest(database, input)).toThrow(/invalid/u);
    });
  });
});

const MAX_SEQUENCE = 9_223_372_036_854_775_807n;

/** A raw row at a chosen sequence, for the ends of the 64-bit range. */
const insertAt = (database: DatabaseSync, seq: bigint, ordinal = 1): void => {
  database
    .prepare(
      `INSERT INTO domain_events(global_sequence, event_id, source, event_type,
         ts_ms, recorded_at, aggregate_type, aggregate_id, aggregate_sequence,
         payload_json)
       VALUES (?, 'event_' || printf('%026d', ?), 'session', 'session.created', 0, ?,
         'session', 'edge', ?, '{}')`,
    )
    .run(seq, ordinal, at(0), ordinal);
};

describe("pruneOldest edge cases", () => {
  it("refuses with storage_corrupt and deletes nothing when the meta row is missing", () => {
    const database = openJournal();
    [0, 1, 2].forEach((second) => append(database, second, 50));
    database.exec("DELETE FROM event_journal_meta");
    const before = rows(database);
    const codeOf = (input: PruneInput): unknown => {
      try {
        pruneOldest(database, input);
        return undefined;
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
    };
    expect(codeOf({ ...noLimit, cutoffMs: start + 1500 })).toBe(
      "storage_corrupt",
    );
    expect(codeOf({ ...noLimit, cutoffMs: 0, maxBytes: 1 << 30 })).toBe(
      "storage_corrupt",
    );
    expect(rows(database)).toEqual(before);
    expect(database.isTransaction).toBe(false);
  });
});

describe("pruneOldest at the largest sequence", () => {
  const edgeIdentities = [{ aggregateId: "edge", aggregateType: "session" }];
  const everything = { ...noLimit, cutoffMs: start + 1 };

  it("never deletes the row at the largest sequence", () => {
    const database = openJournal();
    insertAt(database, MAX_SEQUENCE - 1n, 1);
    insertAt(database, MAX_SEQUENCE, 2);
    expect(pruneOldest(database, everything)).toEqual({
      bySize: false,
      deleted: 1,
      more: false,
    });
    expect(pruneOldest(database, everything)).toEqual({
      bySize: false,
      deleted: 0,
      more: false,
    });
    expect(recount(database).rows).toBe(1);
    expect(meta(database)).toEqual(recount(database));
  });

  it("keeps a lone row at the largest sequence under any size limit", () => {
    const database = openJournal();
    insertAt(database, MAX_SEQUENCE);
    expect(pruneOldest(database, { ...everything, maxBytes: 0 })).toEqual({
      bySize: true,
      deleted: 0,
      more: false,
    });
    expect(recount(database).rows).toBe(1);
  });

  it("admits a resume at the previous sequence and at the head, and expires an older one", () => {
    const database = openJournal();
    insertAt(database, MAX_SEQUENCE - 2n, 1);
    insertAt(database, MAX_SEQUENCE - 1n, 2);
    insertAt(database, MAX_SEQUENCE, 3);
    pruneOldest(database, everything);
    const previous = (MAX_SEQUENCE - 1n).toString();
    const resumed = readEvents(database, context, { since: previous });
    expect(resumed).toMatchObject({
      head: MAX_SEQUENCE.toString(),
      status: "ok",
    });
    expect(resumed.status === "ok" && resumed.events).toHaveLength(1);
    expect(
      readEvents(database, context, { since: MAX_SEQUENCE.toString() }),
    ).toMatchObject({ events: [], status: "ok" });
    expect(
      readEvents(database, context, { since: (MAX_SEQUENCE - 2n).toString() }),
    ).toMatchObject({
      reason: "position_pruned",
      status: "cursor_reset_required",
    });
    expect(
      listObservationRecords(database, { afterCursor: previous, limit: 10 }),
    ).toHaveLength(1);
    expect(
      listObservationRecords(database, {
        afterCursor: MAX_SEQUENCE.toString(),
        limit: 10,
      }),
    ).toEqual([]);
    expect(() =>
      listObservationRecords(database, {
        afterCursor: (MAX_SEQUENCE - 2n).toString(),
        limit: 10,
      }),
    ).toThrow(/no longer covers/u);
  });

  it("produces outputs the public schemas accept", () => {
    const database = openJournal();
    insertAt(database, MAX_SEQUENCE - 1n, 1);
    insertAt(database, MAX_SEQUENCE, 2);
    pruneOldest(database, everything);
    const results = [MAX_SEQUENCE - 2n, MAX_SEQUENCE - 1n, MAX_SEQUENCE].map(
      (since) => readEvents(database, context, { since: since.toString() }),
    );
    results.forEach((result) => {
      expect(eventsReadResultSchema.safeParse(result).success).toBe(true);
    });
    const snapshot = readEventJournalSnapshot(database, edgeIdentities);
    const frame = {
      checkpoint: {
        coverage: "complete",
        cursor: `scur_${"a".repeat(48)}`,
        eventCursor: snapshot.eventCursor,
        instanceId: "instance",
        policyRevision: "1",
        principalId: "principal",
        scopeDigest: `sha256:${"0".repeat(64)}`,
      },
      correlationId: "correlation",
      data: {
        headEventCursor: snapshot.eventCursor,
        oldestAvailableEventCursor: snapshot.oldestAvailableEventCursor,
        reason: "cursor_expired",
        recovery: "resubscribe-without-cursor",
      },
      kind: "gap",
      operationId: "observe.events",
      protocolVersion: MAIA_PROTOCOL_VERSION,
      schemaVersion: NODE_API_SCHEMA_VERSION,
      sequence: "1",
      streamId: "stream",
      terminal: true,
    };
    expect(nodeApiObservationFrameSchema.safeParse(frame)).toMatchObject({
      success: true,
    });
    expect(snapshot).toMatchObject({
      eventCursor: MAX_SEQUENCE.toString(),
      oldestAvailableEventCursor: MAX_SEQUENCE.toString(),
    });
  });
});

describe("pruneOldest invariants", () => {
  it("keeps the counters equal to a recount through random appends and prunes", () => {
    const database = openJournal();
    let seed = 12_345;
    const next = (bound: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % bound;
    };
    let second = 0;
    Array.from({ length: 150 }, () => next(3)).forEach((step) => {
      if (step < 2) {
        second += next(5);
        append(database, second, 20 + next(200));
      } else {
        pruneOldest(database, {
          cutoffMs: start + (second - next(20)) * 1000,
          limit: 1 + next(5),
          maxBytes: next(3) === 0 ? next(2000) : Number.MAX_SAFE_INTEGER,
        });
      }
      expect(meta(database)).toEqual(recount(database));
      expect(contiguous(rows(database))).toBe(true);
    });
  });

  it("rolls the batch back, counters included, when the delete fails", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4].forEach((second) => append(database, second));
    database.exec(`CREATE TEMP TRIGGER refuse_third BEFORE DELETE ON domain_events
      WHEN old.global_sequence = 3 BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    const before = { counters: meta(database), rows: rows(database) };
    expect(() =>
      pruneOldest(database, { ...noLimit, cutoffMs: start + 60_000 }),
    ).toThrow(/refused/u);
    expect(database.isTransaction).toBe(false);
    expect({ counters: meta(database), rows: rows(database) }).toEqual(before);
  });

  it("never reissues a lower ID after everything is pruned and the clock steps back", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-prune-"));
    const path = join(directory, "node.sqlite");
    try {
      const first = openJournal(path);
      const issued = [append(first, 50), append(first, 60)];
      pruneOldest(first, { ...noLimit, cutoffMs: start + 1_000_000 });
      expect(rows(first)).toEqual([]);
      first.close();
      const second = openJournal(path);
      const next = append(second, 1);
      issued.forEach((id) => {
        expect(next > id).toBe(true);
      });
      second.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("lets a second connection append between batches, and fail fast while one runs", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-prune-"));
    const path = join(directory, "node.sqlite");
    try {
      const pruner = openJournal(path);
      const writer = openJournal(path);
      writer.exec("PRAGMA busy_timeout = 0");
      Array.from({ length: 25 }, (_, second) => append(pruner, second));
      let refused = false;
      pruner.setAuthorizer((action, table) => {
        if (!refused && table === "domain_events" && action === 9) {
          refused = true;
          expect(() => append(writer, 99)).toThrow(/locked|busy/iu);
        }
        return 0;
      });
      const input = { ...noLimit, cutoffMs: start + 20_000, limit: 7 };
      Array.from({ length: 5 }).forEach(() => {
        pruneOldest(pruner, input);
        append(writer, 30);
      });
      pruner.setAuthorizer(() => 0);
      expect(refused).toBe(true);
      expect(meta(pruner)).toEqual(recount(pruner));
      expect(rows(pruner)).toHaveLength(10);
      pruner.close();
      writer.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

const context = {
  key: randomBytes(32),
  now: at(0),
  visibleKinds: new Set(["session.created"]),
};
const identities = [{ aggregateId: "a", aggregateType: "session" }];

describe("readers on a pruned journal", () => {
  it("report an empty journal as oldest = head + 1, never pruned and fully pruned", () => {
    const database = openJournal();
    const fresh = readEvents(database, context, { since: "0" });
    expect(fresh).toMatchObject({ head: "0", oldest: "1", status: "ok" });
    expect(readEventJournalSnapshot(database, identities)).toMatchObject({
      eventCursor: "0",
      oldestAvailableEventCursor: "1",
    });
    expect(
      listObservationRecords(database, { afterCursor: "0", limit: 10 }),
    ).toEqual([]);
    [0, 1, 2].forEach((second) => append(database, second));
    pruneOldest(database, { ...noLimit, cutoffMs: start + 60_000 });
    expect(readEvents(database, context, { since: "3" })).toMatchObject({
      events: [],
      head: "3",
      oldest: "4",
      status: "ok",
    });
    expect(readEventJournalSnapshot(database, identities)).toMatchObject({
      eventCursor: "3",
      oldestAvailableEventCursor: "4",
    });
    expect(
      listObservationRecords(database, { afterCursor: "3", limit: 10 }),
    ).toEqual([]);
    expect(() =>
      listObservationRecords(database, { afterCursor: "2", limit: 10 }),
    ).toThrow(/no longer covers/u);
    expect(readEvents(database, context, { since: "2" })).toMatchObject({
      reason: "position_pruned",
      status: "cursor_reset_required",
    });
  });

  it("accept a cursor at oldest - 1 after a partial prune and reject one below it", () => {
    const database = openJournal();
    [0, 1, 2, 3, 4, 5].forEach((second) => append(database, second));
    pruneOldest(database, { ...noLimit, cutoffMs: start + 2500 });
    const accepted = readEvents(database, context, { since: "3" });
    expect(accepted).toMatchObject({ oldest: "4", status: "ok" });
    expect(accepted.status === "ok" && accepted.events).toHaveLength(3);
    expect(readEvents(database, context, { since: "2" })).toMatchObject({
      reason: "position_pruned",
      status: "cursor_reset_required",
    });
    expect(
      listObservationRecords(database, { afterCursor: "3", limit: 10 }),
    ).toHaveLength(3);
    expect(() =>
      listObservationRecords(database, { afterCursor: "2", limit: 10 }),
    ).toThrow(/no longer covers/u);
  });
});

describe("checkpoints", () => {
  it("complete when no reader holds the log, and report incomplete while one does", () => {
    withFile((path) => {
      const database = openJournal(path);
      const reader = openJournal(path);
      database.exec(`PRAGMA busy_timeout = ${String(INCOMING_TIMEOUT)}`);
      append(database, 0);
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM domain_events").get();
      append(database, 1);
      expect(checkpointPassive(database)).toBe(false);
      expect(checkpointTruncateWithoutWaiting(database)).toBe(false);
      expect(timeout(database)).toBe(INCOMING_TIMEOUT);
      reader.exec("COMMIT");
      expect(checkpointPassive(database)).toBe(true);
      expect(checkpointTruncateWithoutWaiting(database)).toBe(true);
      expect(timeout(database)).toBe(INCOMING_TIMEOUT);
      database.close();
      reader.close();
    });
  });

  it("restores the incoming busy timeout when the checkpoint throws", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`PRAGMA busy_timeout = ${String(INCOMING_TIMEOUT)}`);
    database.setAuthorizer((action, name) =>
      action === 19 && name === "wal_checkpoint" ? 1 : 0,
    );
    expect(() => checkpointTruncateWithoutWaiting(database)).toThrow();
    database.setAuthorizer(() => 0);
    expect(timeout(database)).toBe(INCOMING_TIMEOUT);
  });

  it("complete on a database with no write-ahead log", () => {
    const database = new DatabaseSync(":memory:");
    expect(checkpointPassive(database)).toBe(true);
    expect(checkpointTruncateWithoutWaiting(database)).toBe(true);
  });
});

/**
 * A second connection in another thread, with the Node's connection settings,
 * competes for the write lock. Shared-memory barriers order the two sides and
 * a zero-timeout probe shows that the lock holds; no sleep orders anything.
 * Every wait has a deadline, and each test waits for the worker to exit.
 */
const FLAGS = {
  committed: 7,
  done: 3,
  go: 1,
  locked: 0,
  ok: 4,
  probedBusy: 2,
  pruned: 8,
  ready: 6,
  release: 5,
};
const WAIT_MS = 5000;
const SQLITE_BUSY = 5;

const writerScript = `
const { DatabaseSync } = require("node:sqlite");
const { workerData } = require("node:worker_threads");
const flags = new Int32Array(workerData.buffer);
const raise = (index) => { Atomics.store(flags, index, 1); Atomics.notify(flags, index); };
const arrived = (index) => Atomics.wait(flags, index, 0, workerData.waitMs) !== "timed-out";
const database = new DatabaseSync(workerData.path);
database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = " + workerData.busyTimeoutMs);
const insert = () => database.prepare(
  "INSERT INTO domain_events(event_id, source, event_type, ts_ms, recorded_at, aggregate_type, aggregate_id, aggregate_sequence, payload_json) VALUES ('event_' || printf('%026d', ?), 'session', 'session.created', ?, ?, 'session', 'other', ?, ?)"
).run(workerData.id, workerData.tsMs, workerData.recordedAt, workerData.id, workerData.payload);
try {
  raise(workerData.flags.ready);
  if (workerData.mode === "hold") {
    database.exec("BEGIN IMMEDIATE");
    insert();
    raise(workerData.flags.locked);
    if (!arrived(workerData.flags.release)) throw new Error("release never came");
    database.exec("COMMIT");
    raise(workerData.flags.committed);
  } else {
    if (!arrived(workerData.flags.go)) throw new Error("go never came");
    database.exec("PRAGMA busy_timeout = 0");
    try {
      database.exec("BEGIN IMMEDIATE");
      database.exec("ROLLBACK");
    } catch (error) {
      if (error.errcode === workerData.busy) raise(workerData.flags.probedBusy);
    }
    database.exec("PRAGMA busy_timeout = " + workerData.busyTimeoutMs);
    if (!arrived(workerData.flags.pruned)) throw new Error("prune never committed");
    insert();
  }
  raise(workerData.flags.ok);
} catch (error) {
  console.error(String(error));
} finally {
  raise(workerData.flags.done);
}
`;

const PAYLOAD = '{"p":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}';

const openAt = (path: string): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
  return database;
};

const recountMatches = (database: DatabaseSync): boolean => {
  const counters = meta(database);
  const real = recount(database);
  return counters.rows === real.rows && counters.bytes === real.bytes;
};

const seedFive = (database: DatabaseSync): void => {
  Array.from({ length: 5 }, (_, index) => index).forEach((index) => {
    appendEvent(database, {
      aggregateId: "a",
      aggregateSequence: BigInt(index + 1),
      aggregateType: "session",
      kind: "session.created",
      payloadJson: PAYLOAD,
      recordedAt: at(index),
      version: 1,
    });
  });
};

/** Waits for the flag within the deadline and asserts it arrived. */
const arrive = (flags: Int32Array, index: number): void => {
  expect(Atomics.wait(flags, index, 0, WAIT_MS)).not.toBe("timed-out");
};

const raise = (flags: Int32Array, index: number): void => {
  Atomics.store(flags, index, 1);
  Atomics.notify(flags, index);
};

const withContention = async (
  mode: "append" | "hold",
  run: (context: {
    database: DatabaseSync;
    flags: Int32Array;
    path: string;
  }) => void,
): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), "maia-contention-"));
  const path = join(directory, "node.sqlite");
  const database = openAt(path);
  seedFive(database);
  const flags = new Int32Array(new SharedArrayBuffer(64));
  const worker = new Worker(writerScript, {
    eval: true,
    workerData: {
      buffer: flags.buffer,
      busy: SQLITE_BUSY,
      busyTimeoutMs: sqlitePolicy.busyTimeoutMs,
      flags: FLAGS,
      id: 900_000,
      mode,
      path,
      payload: PAYLOAD,
      recordedAt: at(60),
      tsMs: start + 60_000,
      waitMs: WAIT_MS,
    },
  });
  const exited = once(worker, "exit");
  try {
    // The worker is up before the parent takes any lock.
    arrive(flags, FLAGS.ready);
    run({ database, flags, path });
    arrive(flags, FLAGS.done);
    expect(Atomics.load(flags, FLAGS.ok)).toBe(1);
  } finally {
    // Stop a worker that has not finished, then wait for it to exit.
    void worker.terminate();
    await exited;
    database.close();
    rmSync(directory, { force: true, recursive: true });
  }
};

/** True when a zero-timeout writer gets SQLITE_BUSY from the held lock. */
const refusedWhileLocked = (path: string): boolean => {
  const probe = new DatabaseSync(path);
  try {
    probe.exec("PRAGMA busy_timeout = 0");
    probe.exec("BEGIN IMMEDIATE");
    probe.exec("ROLLBACK");
    return false;
  } catch (error) {
    return (error as { errcode?: number }).errcode === SQLITE_BUSY;
  } finally {
    probe.close();
  }
};

describe("pruneOldest with a competing writer", () => {
  it("prunes the journal a lock holder committed, once the holder releases", async () => {
    await withContention("hold", ({ database, flags, path }) => {
      arrive(flags, FLAGS.locked);
      expect(Atomics.load(flags, FLAGS.locked)).toBe(1);
      expect(refusedWhileLocked(path)).toBe(true);
      raise(flags, FLAGS.release);
      arrive(flags, FLAGS.committed);
      // Five seeded rows plus the holder's. The prune starts after the
      // holder commits; a prune that saw five rows would delete two to fit three.
      const each = PAYLOAD.length + rowOverheadBytes;
      const result = pruneOldest(database, {
        cutoffMs: 0,
        limit: 1000,
        maxBytes: 3 * each,
      });
      expect(result).toEqual({ bySize: true, deleted: 3, more: false });
      expect(recountMatches(database)).toBe(true);
    });
  }, 20_000);

  it("lets a competing append run once a running prune has committed", async () => {
    await withContention("append", ({ database, flags }) => {
      let signalled = false;
      database.setAuthorizer((action, table) => {
        if (
          !signalled &&
          action === constants.SQLITE_DELETE &&
          table === "domain_events"
        ) {
          // The prune holds the write lock here. The writer probes it with a
          // zero timeout and must get SQLITE_BUSY before the prune commits.
          signalled = true;
          raise(flags, FLAGS.go);
          arrive(flags, FLAGS.probedBusy);
        }
        return constants.SQLITE_OK;
      });
      const result = pruneOldest(database, {
        cutoffMs: start + 2500,
        limit: 1000,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      database.setAuthorizer(() => constants.SQLITE_OK);
      // The prune has committed, so the writer may run its real insert.
      raise(flags, FLAGS.pruned);
      expect(signalled).toBe(true);
      expect(Atomics.load(flags, FLAGS.probedBusy)).toBe(1);
      expect(result).toEqual({ bySize: false, deleted: 3, more: false });
      arrive(flags, FLAGS.done);
      expect(Atomics.load(flags, FLAGS.ok)).toBe(1);
      expect(
        database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n,
      ).toBe(3);
      expect(recountMatches(database)).toBe(true);
    });
  }, 20_000);
});
