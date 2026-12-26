import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeJournalReader, pruneOldest } from "../../events/index.js";
import { readSession } from "../../session/storage/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { SOURCE_KINDS } from "../hook/index.js";

import { ingestHook, type IngestStore } from "./ingest.js";
import { listActiveHooks, setCursor } from "./queue.js";

const hookA = `hook_${"a".repeat(32)}`;
const hookB = `hook_${"b".repeat(32)}`;
const recordedAt = "2026-11-03T10:00:00.000Z";
const now = "2026-11-03T10:05:00.000Z";
const spec = JSON.stringify({
  allowPrivate: false,
  events: ["session.ended"],
  filters: [],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://receiver.example/hook",
});

const addHook = (database: DatabaseSync, webhookId: string) => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', ?, 'active', 1, '', ?, ?)`,
    )
    .run(webhookId, spec, recordedAt, recordedAt);
};

/** Appends one Session event and returns its sequence. */
const sessionEvent = (
  database: DatabaseSync,
  kind: string,
  sessionId = "session_1",
): bigint => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: sessionId,
      aggregateType: "session",
      kind,
      payloadJson: "{}",
      recordedAt,
    });
  });
  return BigInt(
    Number(
      database
        .prepare("SELECT MAX(global_sequence) AS seq FROM domain_events")
        .get()?.seq,
    ),
  );
};

const storeOf = (database: DatabaseSync): IngestStore => ({
  atLock: (body) =>
    Effect.sync(() =>
      inImmediateTransaction(database, () => body(database, now)),
    ),
  reader: makeJournalReader({
    database,
    key: Effect.succeed(Buffer.alloc(32, 1)),
    visibleKinds: () => new Set(SOURCE_KINDS),
  }),
  readSession,
});

/** One hook's ingest pass alone, so hooks can sit at different positions. */
const ingestOnce = (
  database: DatabaseSync,
  webhookId: string,
  store = storeOf(database),
) =>
  Effect.suspend(() => {
    const hook = listActiveHooks(database).find(({ id }) => id === webhookId);
    if (hook === undefined) throw new Error(`no active ${webhookId}`);
    return ingestHook(store, hook);
  });

const ingest = (
  database: DatabaseSync,
  webhookId: string,
  store?: IngestStore,
) => Effect.runPromise(ingestOnce(database, webhookId, store));

/** Reads once, lets the hook's cursor expire, and reads the journal again from its oldest event. */
const readAfterExpiry = (database: DatabaseSync, webhookId: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* ingestOnce(database, webhookId);
      yield* TestClock.adjust("31 days");
      yield* ingestOnce(database, webhookId);
      yield* ingestOnce(database, webhookId);
    }).pipe(Effect.provide(TestClock.layer())),
  );

/** A store that appends one more event after its first read, before ingest stores that page. */
const writesAfterRead = (database: DatabaseSync, kind: string): IngestStore => {
  const store = storeOf(database);
  const writes = [kind];
  return {
    ...store,
    reader: {
      ...store.reader,
      readPage: (parameters) =>
        store.reader.readPage(parameters).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              writes.splice(0).forEach((next) => sessionEvent(database, next));
            }),
          ),
        ),
    },
  };
};

/**
 * A Node at version 157 whose hook read the journal `read` wrote, then the
 * events `unread` writes, upgraded to 158.
 */
const upgradedAfter = async (
  read: (database: DatabaseSync) => void,
  unread?: (database: DatabaseSync) => void,
) => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 157, recordedAt);
  addHook(database, hookA);
  read(database);
  const page = await Effect.runPromise(
    storeOf(database).reader.readPage({ kinds: [...SOURCE_KINDS], limit: 100 }),
  );
  if (page.result.status !== "ok") throw new Error(page.result.status);
  setCursor(database, { cursor: page.result.next, now, webhookId: hookA });
  unread?.(database);
  applyMigrations(database, 158, recordedAt);
  return database;
};

/** Events no hook reads, enough to fill one read's scan window. */
const fillScanWindow = (database: DatabaseSync) => {
  expect(SOURCE_KINDS).not.toContain("agent.created");
  inImmediateTransaction(database, () => {
    Array.from({ length: 5000 }).forEach(() =>
      appendDerivedEvent(database, {
        aggregateId: "agent_1",
        aggregateType: "agent",
        kind: "agent.created",
        payloadJson: "{}",
        recordedAt,
      }),
    );
  });
};

/** Deletes every journal row up to and including `through`, as retention would. */
const pruneThrough = (database: DatabaseSync, through: bigint) => {
  const limit = Number(
    database
      .prepare(
        "SELECT count(*) AS n FROM domain_events WHERE global_sequence <= ?",
      )
      .get(through)?.n,
  );
  const result = pruneOldest(database, {
    cutoffMs: Date.parse(recordedAt) + 1,
    limit,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
  expect(result.deleted).toBe(limit);
};

const endedFor = (database: DatabaseSync, webhookId: string) =>
  database
    .prepare(
      "SELECT kind FROM webhook_deliveries WHERE webhook_id = ? ORDER BY sequence",
    )
    .all(webhookId)
    .map((row) => String(row.kind));

describe("webhook running notes", () => {
  it("ends an episode once after the journal pruned the event that started it", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    const started = sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    pruneThrough(database, started);
    sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });

  it("gives two hooks at different positions one session.ended each per episode, stop then archive", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    addHook(database, hookB);
    const started = sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    sessionEvent(database, "session.created", "session_2");
    await ingest(database, hookB);
    pruneThrough(database, started);
    sessionEvent(database, "session.stopped");
    sessionEvent(database, "session.archived");
    await ingest(database, hookA);
    await ingest(database, hookB);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
    expect(endedFor(database, hookB)).toEqual(["session.ended"]);
  });

  it("adds no second session.ended when a cursor reset makes the hook read the journal again", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    sessionEvent(database, "session.archived");
    // A cursor the reader cannot verify sends the hook back to the oldest event.
    setCursor(database, { cursor: "ev1.not-a-cursor", now, webhookId: hookA });
    await ingest(database, hookA);
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });

  it("adds no second session.ended when the hook reads the journal again after a prune", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    const started = sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    pruneThrough(database, started);
    setCursor(database, { cursor: "ev1.not-a-cursor", now, webhookId: hookA });
    await ingest(database, hookA);
    sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });
});

describe("webhook running notes after an expired cursor", () => {
  it("sends nothing for a stop it judged before, when the Session started later", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.stopped");
    sessionEvent(database, "session.runtime.started");
    await readAfterExpiry(database, hookA);
    expect(endedFor(database, hookA)).toEqual([]);
  });

  it("keeps one session.ended for an episode whose repeat stop it reads again after a prune", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    const stopped = sessionEvent(database, "session.stopped");
    sessionEvent(database, "session.stopped");
    sessionEvent(database, "session.runtime.resumed");
    await ingest(database, hookA);
    pruneThrough(database, stopped);
    await readAfterExpiry(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });
});

describe("webhook running notes at the upgrade", () => {
  it("seeds, at the hook's own position, a Session already running at the upgrade", async () => {
    using database = await upgradedAfter(
      (journal) => {
        sessionEvent(journal, "session.runtime.started", "session_1");
        sessionEvent(journal, "session.runtime.started", "session_2");
        sessionEvent(journal, "session.stopped", "session_2");
      },
      // It had not read this start yet: the hook notes it as it reads it.
      (journal) =>
        sessionEvent(journal, "session.runtime.started", "session_3"),
    );
    await ingest(database, hookA);
    pruneThrough(
      database,
      BigInt(
        Number(
          database
            .prepare("SELECT MAX(global_sequence) AS seq FROM domain_events")
            .get()?.seq,
        ),
      ),
    );
    ["session_1", "session_2", "session_3"].forEach((sessionId) =>
      sessionEvent(database, "session.stopped", sessionId),
    );
    await ingest(database, hookA);
    const ended = database
      .prepare(
        `SELECT json_extract(body_json, '$.context.sessionId') AS sessionId
         FROM webhook_deliveries WHERE webhook_id = ? ORDER BY sequence`,
      )
      .all(hookA)
      .map((row) => String(row.sessionId));
    expect(ended).toEqual(["session_1", "session_3"]);
  });

  it("seeds at its position when a full scan window of other events hides the next stop", async () => {
    using database = await upgradedAfter(
      (journal) => sessionEvent(journal, "session.runtime.started"),
      (journal) => {
        fillScanWindow(journal);
        sessionEvent(journal, "session.stopped");
      },
    );
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });

  it("sends no second session.ended when the first read after the upgrade finds the cursor expired", async () => {
    using database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 157, recordedAt);
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    // Version 157 sent this stop's session.ended; that delivery row has aged out since.
    sessionEvent(database, "session.stopped");
    await Effect.runPromise(
      Effect.gen(function* () {
        const page = yield* storeOf(database).reader.readPage({
          kinds: [...SOURCE_KINDS],
          limit: 100,
        });
        if (page.result.status !== "ok") throw new Error(page.result.status);
        setCursor(database, {
          cursor: page.result.next,
          now,
          webhookId: hookA,
        });
        applyMigrations(database, 158, recordedAt);
        yield* TestClock.adjust("31 days");
        yield* ingestOnce(database, hookA);
        sessionEvent(database, "session.runtime.resumed");
        sessionEvent(database, "session.stopped");
        yield* ingestOnce(database, hookA);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });

  it("seeds at its position when a stop lands between the read and the write", async () => {
    using database = await upgradedAfter((journal) =>
      sessionEvent(journal, "session.runtime.started"),
    );
    await ingest(database, hookA, writesAfterRead(database, "session.stopped"));
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });
});
