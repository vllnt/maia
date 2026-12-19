import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeJournalReader, pruneOldest } from "../../events/index.js";
import { readSession } from "../../session/storage/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../../testing/database.js";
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

/** Runs one hook's ingest pass alone, so hooks can sit at different positions. */
const ingest = async (database: DatabaseSync, webhookId: string) => {
  const hook = listActiveHooks(database).find(({ id }) => id === webhookId);
  if (hook === undefined) throw new Error(`no active ${webhookId}`);
  await Effect.runPromise(ingestHook(storeOf(database), hook));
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
    const database = makeSessionTestDatabase();
    addHook(database, hookA);
    const started = sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    pruneThrough(database, started);
    sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    expect(endedFor(database, hookA)).toEqual(["session.ended"]);
  });

  it("gives two hooks at different positions one session.ended each per episode, stop then archive", async () => {
    const database = makeSessionTestDatabase();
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
    const database = makeSessionTestDatabase();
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

  it("seeds, at the hook's own position, a Session already running at the upgrade", async () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 157, recordedAt);
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started", "session_1");
    sessionEvent(database, "session.runtime.started", "session_2");
    sessionEvent(database, "session.stopped", "session_2");
    // The hook read this far before the upgrade.
    const read = await Effect.runPromise(
      storeOf(database).reader.readPage({
        kinds: [...SOURCE_KINDS],
        limit: 100,
      }),
    );
    if (read.result.status !== "ok") throw new Error(read.result.status);
    setCursor(database, { cursor: read.result.next, now, webhookId: hookA });
    // It had not read this start yet: the hook notes it as it reads it.
    const last = sessionEvent(database, "session.runtime.started", "session_3");
    applyMigrations(database, 158, recordedAt);
    await ingest(database, hookA);
    pruneThrough(database, last);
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
});
