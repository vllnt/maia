import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  EVENT_KIND_REGISTRY,
  type EventsReadResult,
  MAX_EVENTS_READ_PAGE_BYTES,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { makeMigratedTestDatabase } from "../testing/database/index.js";

import { appendEvent } from "./append.js";
import { filterDigest, mintCursor } from "./cursor/index.js";
import {
  type EventsReadContext,
  readEvents,
  readEventsPage,
  SCAN_WINDOW,
} from "./read.js";
import { pruneOldest } from "./retention/index.js";

const at = "2026-10-30T10:00:00.250Z";
const now = "2026-10-31T10:00:00.000Z";
const key = randomBytes(32);
// Kinds whose payload schema accepts an empty object.
const [kindA, kindB, kindC] = EVENT_KIND_REGISTRY.map(
  ({ kind }) => kind,
).filter(
  (kind) =>
    kind.startsWith("session.") &&
    !["session.activity.changed", "session.runtime.failed"].includes(kind),
);
if (kindA === undefined || kindB === undefined || kindC === undefined)
  throw new Error("The registry needs three kinds.");

const openJournal = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(at);
  return database;
};

const context = (
  visible: readonly string[] = [kindA, kindB],
  overrides: Partial<EventsReadContext> = {},
): EventsReadContext => ({
  key,
  now,
  visibleKinds: new Set(visible),
  ...overrides,
});

let counter = 0;
const append = (
  database: DatabaseSync,
  kind: string,
  extra: { payload?: string; subject?: string } = {},
) => {
  counter += 1;
  return appendEvent(database, {
    aggregateId: extra.subject ?? `s${String(counter)}`,
    aggregateSequence: 1n,
    aggregateType: "session",
    kind,
    payloadJson: extra.payload ?? "{}",
    recordedAt: at,
    version: 1,
  });
};

const ok = (result: EventsReadResult) => {
  if (result.status !== "ok")
    throw new Error(`Expected a page: ${result.status}`);
  return result;
};
const reset = (result: EventsReadResult) => {
  if (result.status !== "cursor_reset_required")
    throw new Error(`Expected a reset: ${result.status}`);
  return result;
};
const sequences = (result: EventsReadResult): string[] =>
  ok(result).events.map((event) => event.seq);

const seed = (database: DatabaseSync): void => {
  [kindA, kindB, kindC, kindA, kindB, kindA].forEach((kind) => {
    append(database, kind);
  });
};

describe("readEvents", () => {
  it("reads an empty journal as head 0 and oldest 1, then resumes from its cursor", () => {
    const database = openJournal();
    const first = ok(readEvents(database, context(), {}));
    expect([first.events, first.head, first.oldest]).toEqual([[], "0", "1"]);
    append(database, kindA);
    expect(
      sequences(readEvents(database, context(), { since: first.next })),
    ).toEqual(["1"]);
  });

  it("pages in order, hides kinds the request cannot see, and ends at the head", () => {
    const database = openJournal();
    seed(database);
    const first = ok(readEvents(database, context(), { limit: 2 }));
    expect(sequences(first)).toEqual(["1", "2"]);
    const second = ok(
      readEvents(database, context(), { limit: 2, since: first.next }),
    );
    expect(sequences(second)).toEqual(["4", "5"]);
    const third = ok(
      readEvents(database, context(), { limit: 2, since: second.next }),
    );
    expect(sequences(third)).toEqual(["6"]);
    const done = ok(readEvents(database, context(), { since: third.next }));
    expect(done.events).toEqual([]);
    expect(done.head).toBe("6");
  });

  it("narrows by kind and subject without moving the position", () => {
    const database = openJournal();
    seed(database);
    append(database, kindA, { subject: "target" });
    const byKind = ok(readEvents(database, context(), { kinds: [kindB] }));
    expect(sequences(byKind)).toEqual(["2", "5"]);
    expect(byKind.next).not.toBe(ok(readEvents(database, context(), {})).next);
    const bySubject = readEvents(database, context(), {
      subject: { id: "target", type: "session" },
    });
    expect(sequences(bySubject)).toEqual(["7"]);
  });

  it("resolves an event ID and a sequence to the same position as a cursor", () => {
    const database = openJournal();
    seed(database);
    const byCursor = readEvents(database, context(), { since: "2" });
    const id = ok(readEvents(database, context(), { limit: 2 })).events[1]?.id;
    expect(readEvents(database, context(), { since: id })).toEqual(byCursor);
    const viaCursor = ok(readEvents(database, context(), { limit: 2 })).next;
    expect(readEvents(database, context(), { since: viaCursor })).toEqual(
      byCursor,
    );
  });

  it("fits a page to 192 KiB and always returns at least one event", () => {
    const database = openJournal();
    const big = JSON.stringify({ text: "x".repeat(60 * 1024) });
    [1, 2, 3, 4].forEach(() => append(database, kindA, { payload: big }));
    const page = ok(readEvents(database, context(), {}));
    expect(sequences(page)).toEqual(["1", "2", "3"]);
    const rest = ok(readEvents(database, context(), { since: page.next }));
    expect(sequences(rest)).toEqual(["4"]);
  });

  it("keeps the serialized page within the budget, not just the events", () => {
    const database = openJournal();
    const payload = JSON.stringify({ text: "x".repeat(32 * 1024 - 64) });
    [1, 2, 3, 4, 5, 6, 7, 8].forEach(() =>
      append(database, kindA, { payload }),
    );
    const first = ok(readEvents(database, context(), {}));
    const second = ok(readEvents(database, context(), { since: first.next }));
    [first, second].forEach((page) => {
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
        MAX_EVENTS_READ_PAGE_BYTES,
      );
    });
    expect(first.events.length).toBeGreaterThan(1);
    expect(first.events.length).toBeLessThan(8);
  });
});

describe("scan bounds", () => {
  it("starts a read without a cursor at the oldest event, past the window", () => {
    const database = openJournal();
    const total = Number(SCAN_WINDOW) + 5;
    Array.from({ length: total }).forEach(() => append(database, kindC));
    append(database, kindA);
    prune(database, total);
    const first = ok(readEvents(database, context(), {}));
    expect(sequences(first)).toEqual([String(total + 1)]);
    expect(first.oldest).toBe(String(total + 1));
    const next = ok(readEvents(database, context(), { since: first.next }));
    expect(next.events).toEqual([]);
  });

  it("skips the scan when no kind can match and resumes at the head", () => {
    const database = openJournal();
    seed(database);
    const page = ok(readEvents(database, context([]), {}));
    expect(page.events).toEqual([]);
    append(database, kindA);
    expect(
      sequences(readEvents(database, context(), { since: page.next })),
    ).toEqual(["7"]);
  });

  it("advances by the scan window over events the caller cannot see", () => {
    const database = openJournal();
    const hidden = Number(SCAN_WINDOW) + 2;
    Array.from({ length: hidden }).forEach(() => append(database, kindC));
    append(database, kindA);
    const first = ok(readEvents(database, context(), {}));
    expect(first.events).toEqual([]);
    expect(first.head).toBe(String(hidden + 1));
    const second = ok(readEvents(database, context(), { since: first.next }));
    expect(sequences(second)).toEqual([String(hidden + 1)]);
    const viaNumber = ok(
      readEvents(database, context(), { since: SCAN_WINDOW.toString() }),
    );
    expect(sequences(viaNumber)).toEqual([String(hidden + 1)]);
  });
});

describe("node identity", () => {
  it("stamps envelopes with the journal node ID, whatever the key", () => {
    const database = openJournal();
    seed(database);
    const stored = String(
      database.prepare("SELECT node_id AS id FROM event_journal_meta").get()
        ?.id,
    );
    const nodes = [key, randomBytes(32)].map((signing) =>
      ok(
        readEvents(database, context(undefined, { key: signing }), {}),
      ).events.map((event) => event.node),
    );
    expect(new Set(nodes.flat())).toEqual(new Set([stored]));
  });
});

describe("cursor validity", () => {
  it("refuses a cursor for another filter, another key or garbage", () => {
    const database = openJournal();
    seed(database);
    const { next } = ok(readEvents(database, context(), { kinds: [kindA] }));
    const invalid = { method: "events.read", status: "invalid_cursor" };
    expect(readEvents(database, context(), { since: next })).toEqual(invalid);
    expect(
      readEvents(database, context([kindA, kindB], { key: randomBytes(32) }), {
        kinds: [kindA],
        since: next,
      }),
    ).toEqual(invalid);
    expect(
      readEvents(database, context(), { since: "ev1.AAAAAAAAAAAAAAAAAAAA" }),
    ).toEqual(invalid);
    expect(
      readEvents(database, context(), {
        since: "event_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      }),
    ).toEqual(invalid);
  });

  it("answers an expired cursor with a reset to the oldest event", () => {
    const database = openJournal();
    seed(database);
    const { next } = ok(readEvents(database, context(), {}));
    const later = "2026-12-01T10:00:00.000Z";
    const result = reset(
      readEvents(database, context(undefined, { now: later }), { since: next }),
    );
    expect(result.reason).toBe("cursor_expired");
    expect(result.oldest).toBe("1");
  });

  it("tells its caller where an expired cursor stood, only when that still fits the journal", () => {
    const database = openJournal();
    seed(database);
    const later = context(undefined, { now: "2026-12-01T10:00:00.000Z" });
    const pageAfter = (since: string) =>
      readEventsPage(database, later, { since }).after;
    expect(pageAfter(cursorAt(database, 2))).toBe(2n);
    expect(pageAfter(cursorAt(database, 2, { epoch: "epoch_other" }))).toBe(
      undefined,
    );
    expect(pageAfter(cursorAt(database, 99))).toBe(undefined);
    expect(
      readEvents(database, later, { since: cursorAt(database, 2) }),
    ).not.toHaveProperty("after");
  });

  it("does not widen what a less privileged request sees", () => {
    const database = openJournal();
    seed(database);
    const privileged = ok(
      readEvents(database, context([kindA, kindB, kindC]), { limit: 1 }),
    );
    const narrower = readEvents(database, context([kindA]), {
      since: privileged.next,
    });
    expect(sequences(narrower)).toEqual(["4", "6"]);
    const none = readEvents(database, context([]), { since: privileged.next });
    expect(ok(none).events).toEqual([]);
  });
});

const prune = (database: DatabaseSync, through: number): void => {
  database.exec(
    `DELETE FROM domain_events WHERE global_sequence <= ${String(through)}`,
  );
};
const cursorAt = (
  database: DatabaseSync,
  seq: number,
  overrides: { epoch?: string; node?: string } = {},
): string => {
  const meta = database
    .prepare("SELECT epoch, node_id AS node FROM event_journal_meta")
    .get();
  const epoch = String(meta?.epoch);
  return mintCursor(key, {
    epoch: overrides.epoch ?? epoch,
    expiresAt: "2026-11-15T10:00:00.000Z",
    filterDigest: filterDigest({}),
    node: overrides.node ?? String(meta?.node),
    seq: String(seq),
  });
};

describe("reset boundaries", () => {
  it("accepts oldest-1 and head, resets below oldest-1 and above head", () => {
    const database = openJournal();
    seed(database);
    prune(database, 3);
    const read = (seq: number) =>
      readEvents(database, context(), { since: cursorAt(database, seq) });
    expect(sequences(read(3))).toEqual(["4", "5", "6"]);
    expect(reset(read(2)).reason).toBe("position_pruned");
    expect(ok(read(6)).events).toEqual([]);
    const ahead = reset(read(7));
    expect([ahead.reason, ahead.head, ahead.oldest]).toEqual([
      "position_ahead",
      "6",
      "4",
    ]);
  });

  it("issues a reset cursor just before oldest that skips nothing", () => {
    const database = openJournal();
    seed(database);
    prune(database, 3);
    const { next } = reset(
      readEvents(database, context(), { since: cursorAt(database, 1) }),
    );
    expect(sequences(readEvents(database, context(), { since: next }))).toEqual(
      ["4", "5", "6"],
    );
  });

  it("resumes a reader's cursor after the real pruner deleted past it", () => {
    const database = openJournal();
    seed(database);
    const page = ok(readEvents(database, context(), { limit: 2 }));
    expect(sequences(page)).toEqual(["1", "2"]);
    // The real pruner expires the three oldest rows, every one recorded before the cutoff.
    const cutoffMs = Date.parse(at) + 1;
    const result = pruneOldest(database, {
      cutoffMs,
      limit: 3,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(result.deleted).toBe(3);
    const stale = reset(readEvents(database, context(), { since: page.next }));
    expect(stale.reason).toBe("position_pruned");
    // The reset cursor sits before the oldest kept row and skips nothing.
    const resumed = ok(readEvents(database, context(), { since: stale.next }));
    expect(sequences(resumed)).toEqual(["4", "5", "6"]);
    append(database, kindA);
    expect(
      sequences(readEvents(database, context(), { since: resumed.next })),
    ).toEqual(["7"]);
  });

  it("keeps the head of an emptied journal and resets below it", () => {
    const database = openJournal();
    seed(database);
    prune(database, 6);
    const read = (seq: number) =>
      readEvents(database, context(), { since: cursorAt(database, seq) });
    const empty = ok(read(6));
    expect([empty.events, empty.head, empty.oldest]).toEqual([[], "6", "7"]);
    expect(reset(read(5)).reason).toBe("position_pruned");
    append(database, kindA);
    expect(sequences(read(6))).toEqual(["7"]);
  });

  it("resets a cursor of another Node or another epoch", () => {
    const database = openJournal();
    seed(database);
    const other = readEvents(database, context(), {
      since: cursorAt(database, 2, { node: "node_other" }),
    });
    expect(reset(other).reason).toBe("epoch_changed");
    const stale = cursorAt(database, 2);
    database.exec(
      "UPDATE event_journal_meta SET epoch = lower(hex(randomblob(16)))",
    );
    const restored = reset(readEvents(database, context(), { since: stale }));
    expect(restored.reason).toBe("epoch_changed");
    expect(
      sequences(readEvents(database, context(), { since: restored.next })),
    ).toEqual(["1", "2", "4", "5", "6"]);
  });
});

const TEARDOWN = "session.teardown.completed";
const UNREGISTERED = "session.unregistered.kind";

/** A row journaled outside `appendEvent`: an earlier Node's payload version, or a kind the registry does not know. */
const insertRaw = (
  database: DatabaseSync,
  row: {
    readonly id: string;
    readonly kind: string;
    readonly payload: unknown;
    readonly subject: string;
    readonly version: number;
  },
): void => {
  database
    .prepare(
      `INSERT INTO domain_events(event_id, source, event_type, schema_version, ts_ms,
        recorded_at, aggregate_type, aggregate_id, aggregate_sequence, command_id, payload_json)
       VALUES (?, 'session', ?, ?, ?, ?, 'session-worktree-teardown', ?, 1, NULL, ?)`,
    )
    .run(
      row.id,
      row.kind,
      row.version,
      Date.parse(at),
      at,
      row.subject,
      JSON.stringify(row.payload),
    );
};

describe("payload versions", () => {
  it("serves a kind at its registered version alone, and never a kind the registry does not know", () => {
    const database = openJournal();
    insertRaw(database, {
      id: "event_00000000000000000000000001",
      kind: TEARDOWN,
      payload: {
        reason: "exited with code 3",
        sessionId: "session_1",
        state: "failed",
      },
      subject: "session_1",
      version: 1,
    });
    insertRaw(database, {
      id: "event_00000000000000000000000002",
      kind: TEARDOWN,
      payload: {
        reasonCode: "timed_out",
        sessionId: "session_2",
        state: "failed",
      },
      subject: "session_2",
      version: 2,
    });
    insertRaw(database, {
      id: "event_00000000000000000000000003",
      kind: UNREGISTERED,
      payload: {},
      subject: "session_3",
      version: 1,
    });
    const page = ok(
      readEvents(database, context([TEARDOWN, UNREGISTERED]), {}),
    );
    expect(
      page.events.map(({ kind, subject, v }) => [kind, subject.id, v]),
    ).toEqual([[TEARDOWN, "session_2", 2]]);
  });
});
