import type { DatabaseSync } from "node:sqlite";

import { WEBHOOK_SECRET_ENV_PREFIX } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import {
  latestKindsIn,
  makeJournalReader,
  pruneOldest,
} from "../../events/index.js";
import { readSession } from "../../session/storage/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { SOURCE_KINDS } from "../hook/index.js";
import { makeWebhooksDatabaseOperations } from "../index.js";

import { ingestHook, type IngestStore } from "./ingest.js";
import { listActiveHooks, prepareHooksForPrune } from "./queue.js";

const hookA = `hook_${"a".repeat(32)}`;
const hookB = `hook_${"b".repeat(32)}`;
/** One fixed clock: every event, write and prune uses these instants. */
const recordedAt = "2026-11-03T10:00:00.000Z";
const now = "2026-11-03T10:05:00.000Z";
const key = Buffer.alloc(32, 1);
const spec = JSON.stringify({
  allowPrivate: false,
  events: ["session.ended"],
  filters: [],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://receiver.example/hook",
});

const addHook = (database: DatabaseSync, webhookId: string, json = spec) => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', ?, 'active', 1, '', ?, ?)`,
    )
    .run(webhookId, json, recordedAt, recordedAt);
};

/** The newest sequence the journal holds. */
const head = (database: DatabaseSync): bigint =>
  BigInt(
    Number(
      database
        .prepare("SELECT MAX(global_sequence) AS seq FROM domain_events")
        .get()?.seq,
    ),
  );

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
  return head(database);
};

/** Deletes the journal through `through` as the Node's pruner does: the hooks get ready in the same transaction first. */
const pruneThrough = (database: DatabaseSync, through: bigint) => {
  const limit = Number(
    database
      .prepare(
        "SELECT count(*) AS n FROM domain_events WHERE global_sequence <= ?",
      )
      .get(through)?.n,
  );
  const result = pruneOldest(
    database,
    // Every row counts as expired; `limit` alone stops the batch at `through`.
    {
      cutoffMs: Number.MAX_SAFE_INTEGER,
      limit,
      maxBytes: Number.MAX_SAFE_INTEGER,
    },
    {
      beforeDelete: (last) => {
        prepareHooksForPrune(database, key, last);
      },
    },
  );
  expect(result.deleted).toBe(limit);
};

const storeOf = (database: DatabaseSync): IngestStore => ({
  atLock: (body) =>
    Effect.sync(() =>
      inImmediateTransaction(database, () => body(database, now)),
    ),
  reader: makeJournalReader({
    database,
    key: Effect.succeed(key),
    visibleKinds: () => new Set(SOURCE_KINDS),
  }),
  readSession,
});

/** Adds a hook the way the Node does, through its webhook operations: preview, then confirm. Returns its ID. */
const addConfirmed = (database: DatabaseSync): Promise<string> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const operations = makeWebhooksDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      const shown = yield* operations.executeWebhooksRequest(
        "actor_local_user",
        {
          method: "webhooks.change.preview",
          parameters: {
            change: {
              kind: "add",
              spec: {
                allowPrivate: false,
                events: ["session.ended"],
                filters: [],
                secretEnv: `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`,
                url: "https://receiver.example/hook",
              },
            },
            commandId: "command_hook_add",
          },
        },
      );
      if (shown.method !== "webhooks.change.preview")
        throw new Error("preview");
      const added = yield* operations.executeWebhooksRequest(
        "actor_local_user",
        {
          method: "webhooks.change.confirm",
          parameters: {
            change: shown.change,
            commandId: shown.commandId,
            inputDigest: shown.inputDigest,
            proof: shown.proof,
          },
        },
      );
      if (added.method !== "webhooks.change.confirm")
        throw new Error("confirm");
      return added.webhook.id;
    }),
  );

const ingest = (
  database: DatabaseSync,
  webhookId: string,
  store = storeOf(database),
) =>
  Effect.runPromise(
    Effect.suspend(() => {
      const hook = listActiveHooks(database).find(({ id }) => id === webhookId);
      if (hook === undefined) throw new Error(`no active ${webhookId}`);
      return ingestHook(store, hook);
    }),
  );

/** A store whose first read lets a prune through the head commit before ingest stores the page. */
const prunedAfterRead = (database: DatabaseSync): IngestStore => {
  const store = storeOf(database);
  let pruned = false;
  return {
    ...store,
    reader: {
      ...store.reader,
      readPage: (parameters) =>
        store.reader.readPage(parameters).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (pruned) return;
              pruned = true;
              pruneThrough(database, head(database));
            }),
          ),
        ),
    },
  };
};

const eventIdAt = (database: DatabaseSync, seq: bigint) =>
  String(
    database
      .prepare(
        "SELECT event_id AS id FROM domain_events WHERE global_sequence = ?",
      )
      .get(seq)?.id,
  );

const sentEvents = (database: DatabaseSync, webhookId: string) =>
  database
    .prepare(
      "SELECT event_id AS id FROM webhook_deliveries WHERE webhook_id = ? AND kind = 'session.ended' ORDER BY sequence",
    )
    .all(webhookId)
    .map((row) => String(row.id));

const notesOf = (database: DatabaseSync, webhookId: string) => ({
  mark: database
    .prepare(
      "SELECT running_through AS mark FROM webhooks WHERE webhook_id = ?",
    )
    .get(webhookId)?.mark,
  running: database
    .prepare(
      "SELECT session_id AS id FROM webhook_session_running WHERE webhook_id = ? ORDER BY session_id",
    )
    .all(webhookId)
    .map((row) => String(row.id)),
});

const gapResets = (database: DatabaseSync, webhookId: string) =>
  Number(
    database
      .prepare("SELECT gap_resets AS n FROM webhooks WHERE webhook_id = ?")
      .get(webhookId)?.n,
  );

describe("hooks before a prune", () => {
  it("seeds every active hook first, also one the engine never read and one whose spec no longer parses", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    addHook(database, hookB, "{}");
    sessionEvent(database, "session.runtime.started");
    sessionEvent(database, "session.runtime.started", "session_2");
    const through = sessionEvent(database, "session.stopped", "session_2");
    pruneThrough(database, through);
    expect(notesOf(database, hookA)).toEqual({
      mark: Number(through),
      running: ["session_1"],
    });
    expect(notesOf(database, hookB)).toEqual(notesOf(database, hookA));
    // The second hook comes back with a spec that parses, after the prune.
    database
      .prepare("UPDATE webhooks SET spec_json = ? WHERE webhook_id = ?")
      .run(spec, hookB);
    const stop = sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    await ingest(database, hookB);
    expect(sentEvents(database, hookA)).toEqual([eventIdAt(database, stop)]);
    expect(sentEvents(database, hookB)).toEqual([eventIdAt(database, stop)]);
  });

  it("folds the lifecycle events a hook had not read into its notes, through the last one the prune deletes", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    sessionEvent(database, "session.stopped");
    // The prune ends at this start, which the hook never read.
    const started = sessionEvent(
      database,
      "session.runtime.started",
      "session_2",
    );
    pruneThrough(database, started);
    expect(notesOf(database, hookA)).toEqual({
      mark: Number(started),
      running: ["session_2"],
    });
    sessionEvent(database, "session.archived");
    const stop = sessionEvent(database, "session.stopped", "session_2");
    await ingest(database, hookA);
    await ingest(database, hookA);
    // The first stop went unread with the prune, and the reset says so.
    expect(sentEvents(database, hookA)).toEqual([eventIdAt(database, stop)]);
    expect(gapResets(database, hookA)).toBe(1);
  });

  it("leaves a hook that already read past the prune as it was", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    const started = sessionEvent(database, "session.runtime.started");
    sessionEvent(database, "session.created", "session_2");
    await ingest(database, hookA);
    const before = notesOf(database, hookA);
    pruneThrough(database, started);
    expect(notesOf(database, hookA)).toEqual(before);
  });

  it("seeds a hook not seeded yet through its signed cursor when that stands past the prune", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    const started = sessionEvent(database, "session.runtime.started");
    const stopped = sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    // As a hook from before the notes: a cursor past both events, no mark, no notes.
    database.prepare("UPDATE webhooks SET running_through = NULL").run();
    database.prepare("DELETE FROM webhook_session_running").run();
    pruneThrough(database, started);
    expect(notesOf(database, hookA)).toEqual({
      mark: Number(stopped),
      running: [],
    });
  });

  it("reads a page a prune overtook again, so the gap shows", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    await ingest(database, hookA);
    sessionEvent(database, "session.stopped");
    await ingest(database, hookA, prunedAfterRead(database));
    expect(gapResets(database, hookA)).toBe(0);
    await ingest(database, hookA);
    expect(gapResets(database, hookA)).toBe(1);
    expect(notesOf(database, hookA).running).toEqual([]);
    sessionEvent(database, "session.runtime.resumed");
    const stop = sessionEvent(database, "session.stopped");
    await ingest(database, hookA);
    expect(sentEvents(database, hookA)).toEqual([eventIdAt(database, stop)]);
  });
});

describe("the latest kind per identity in a range", () => {
  it("leaves out the event at `after` and keeps the one at `through`", () => {
    using database = makeSessionTestDatabase();
    const first = sessionEvent(database, "session.runtime.started");
    const stopped = sessionEvent(database, "session.stopped");
    const kinds = ["session.runtime.started", "session.stopped"];
    expect(
      latestKindsIn(database, { after: first, kinds, through: stopped }),
    ).toEqual([{ id: "session_1", kind: "session.stopped" }]);
    expect(
      latestKindsIn(database, { after: 0n, kinds, through: first }),
    ).toEqual([{ id: "session_1", kind: "session.runtime.started" }]);
    expect(
      latestKindsIn(database, { after: stopped, kinds, through: stopped }),
    ).toEqual([]);
  });
});

describe("hooks added after a prune", () => {
  it("ends once a Session whose start a prune deleted before the hook was added", async () => {
    using database = makeSessionTestDatabase();
    pruneThrough(database, sessionEvent(database, "session.runtime.started"));
    const tail = sessionEvent(database, "session.runtime.started", "session_5");
    const added = await addConfirmed(database);
    // Seeded at creation, before any read: the set, then the rest of the journal.
    expect(notesOf(database, added)).toEqual({
      mark: Number(tail),
      running: ["session_1", "session_5"],
    });
    const stop = sessionEvent(database, "session.stopped");
    await ingest(database, added);
    expect(sentEvents(database, added)).toEqual([eventIdAt(database, stop)]);
    expect(gapResets(database, added)).toBe(0);
  });

  it("counts a gap when a prune deletes a stop the hook had not read yet", async () => {
    using database = makeSessionTestDatabase();
    sessionEvent(database, "session.runtime.started");
    const added = await addConfirmed(database);
    const stop = sessionEvent(database, "session.stopped");
    sessionEvent(database, "session.runtime.started", "session_2");
    pruneThrough(database, stop);
    await ingest(database, added);
    expect(sentEvents(database, added)).toEqual([]);
    expect(gapResets(database, added)).toBe(1);
  });

  it("counts no gap for a hook added to a journal a prune emptied", async () => {
    using database = makeSessionTestDatabase();
    const only = sessionEvent(database, "session.runtime.started");
    pruneThrough(database, only);
    const added = await addConfirmed(database);
    // The registration position is the sequence the journal last issued, not its empty head.
    const { start } = database
      .prepare(
        "SELECT start_sequence AS start FROM webhooks WHERE webhook_id = ?",
      )
      .get(added) as { start: number };
    expect(BigInt(start)).toBe(only);
    await ingest(database, added);
    expect(gapResets(database, added)).toBe(0);
  });

  it("notes, on a journal never pruned, what reading the whole journal gives", async () => {
    using database = makeSessionTestDatabase();
    addHook(database, hookA);
    sessionEvent(database, "session.runtime.started");
    sessionEvent(database, "session.runtime.started", "session_2");
    sessionEvent(database, "session.stopped", "session_2");
    sessionEvent(database, "session.runtime.started", "session_3");
    sessionEvent(database, "session.runtime.failed", "session_3");
    sessionEvent(database, "session.runtime.started", "session_4");
    sessionEvent(database, "session.stopped", "session_4");
    sessionEvent(database, "session.runtime.resumed", "session_4");
    const added = await addConfirmed(database);
    // The hook that reads the whole journal starts where the added one does.
    database
      .prepare("UPDATE webhooks SET start_sequence = ? WHERE webhook_id = ?")
      .run(head(database), hookA);
    await ingest(database, hookA);
    await ingest(database, added);
    expect(notesOf(database, added).running).toEqual([
      "session_1",
      "session_3",
      "session_4",
    ]);
    expect(notesOf(database, added).running).toEqual(
      notesOf(database, hookA).running,
    );
    ["session_1", "session_2", "session_3", "session_4"].forEach((id) =>
      sessionEvent(database, "session.stopped", id),
    );
    await ingest(database, hookA);
    await ingest(database, added);
    expect(sentEvents(database, added)).toHaveLength(3);
    expect(sentEvents(database, added)).toEqual(sentEvents(database, hookA));
  });
});

describe("an upgraded hook whose cursor no longer verifies", () => {
  it("delivers the end of a start between its mark and its registration once, with no gap", async () => {
    using database = makeSessionTestDatabase();
    const markAt = sessionEvent(
      database,
      "session.runtime.started",
      "session_9",
    );
    const start = sessionEvent(
      database,
      "session.runtime.started",
      "session_1",
    );
    const registration = sessionEvent(
      database,
      "session.runtime.started",
      "session_8",
    );
    // Read up to `markAt` before the upgrade, with a cursor signed by a key since lost.
    const lostKeyPage = await Effect.runPromise(
      makeJournalReader({
        database,
        key: Effect.succeed(Buffer.alloc(32, 2)),
        visibleKinds: () => new Set(SOURCE_KINDS),
      }).readPage({ kinds: [...SOURCE_KINDS], limit: 1, since: "0" }),
    );
    if (lostKeyPage.result.status !== "ok") throw new Error("expected a page");
    addHook(database, hookA);
    database
      .prepare(
        "UPDATE webhooks SET start_sequence = ?, running_through = ?, cursor = ? WHERE webhook_id = ?",
      )
      .run(registration, markAt, lostKeyPage.result.next, hookA);
    expect(markAt < start && start < registration).toBe(true);
    // The first tick resets the cursor; the next reads from the registration.
    await ingest(database, hookA);
    const stop = sessionEvent(database, "session.stopped", "session_1");
    await ingest(database, hookA);
    await ingest(database, hookA);
    expect({
      gapResets: gapResets(database, hookA),
      sent: sentEvents(database, hookA),
    }).toEqual({ gapResets: 0, sent: [eventIdAt(database, stop)] });
  });
});
