import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { EVENT_KIND_REGISTRY, MAX_EVENT_PAYLOAD_BYTES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { commitCommand } from "../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/index.js";
import { makeMigratedTestDatabase } from "../testing/database/index.js";

import { appendEvent, guardJournal } from "./append.js";
import { decodeEventId } from "./cursor/index.js";
import { readEvents } from "./read.js";

const at = "2026-10-30T10:00:00.250Z";

const openJournal = (path = ":memory:"): DatabaseSync => {
  if (path === ":memory:") return makeMigratedTestDatabase(at);
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at);
  return database;
};

const base = {
  aggregateId: "s1",
  aggregateType: "session",
  kind: "session.created",
  payloadJson: "{}",
  recordedAt: at,
  version: 1,
} as const;

const ACTIVITY_KIND = "session.activity.changed";

/** Kinds that carry their own payload schema, with a payload each accepts. */
const OWN_PAYLOAD_JSON: ReadonlyMap<string, string> = new Map([
  [
    "admission.refused",
    '{"reasonClass":"saturated","scope":"session.capacity"}',
  ],
  [
    "approval.requested",
    '{"approvalId":"approval_1","kind":"tool","sessionId":"session_1","status":"pending","turnId":"turn_1"}',
  ],
  [
    "approval.resolved",
    '{"actorId":"person_1","approvalId":"approval_1","kind":"tool","sessionId":"session_1","status":"denied","turnId":"turn_1"}',
  ],
  ["drift.raised", '{"kind":"stall","rule":"S1","sessionId":"session_1"}'],
  ["drift.settled", '{"kind":"stall","rule":"S1","sessionId":"session_1"}'],
  [
    "goal.changed",
    `{"change":"set","digest":"sha256:${"a".repeat(64)}","previousRevision":null,"revision":"1","sessionId":"session_1"}`,
  ],
  [
    "inbox.must-read.posted",
    `{"itemId":"inbox_${"b".repeat(32)}","sessionId":"session_1"}`,
  ],
  [
    "interaction.answered",
    '{"interactionId":"interaction_1","lifecycleStatus":"answered","projectId":"project_1","sessionId":"session_1"}',
  ],
  [
    "interaction.cancelled",
    '{"interactionId":"interaction_1","lifecycleStatus":"cancelled","projectId":"project_1","sessionId":"session_1"}',
  ],
  [
    "interaction.created",
    '{"interactionId":"interaction_1","lifecycleStatus":"pending","projectId":"project_1","sessionId":"session_1"}',
  ],
  [
    "node.memory.changed",
    '{"availablePercent":8,"level":"refuse","previousLevel":"warn","thresholdPercent":10}',
  ],
  [
    "node.repository.readopted",
    '{"fromDevice":"16777233","gitCommonInode":"1038872633","rootInode":"1038872600","subject":"repository","subjectId":"repository_01","toDevice":"16777231"}',
  ],
  ["node.started", '{"previousShutdown":"clean"}'],
  ["node.stopping", '{"reason":"stop"}'],
  [
    "project.instructions.changed",
    `{"digest":"sha256:${"a".repeat(64)}","previousRevision":"0","projectId":"project_1","revision":"1"}`,
  ],
  [
    "project.knowledge.changed",
    '{"fileCount":1,"previousRevision":"0","projectId":"project_1","revision":"1","totalBytes":12}',
  ],
  [
    "project.page.changed",
    '{"blockIds":["blk_about"],"pageId":"page_1","projectId":"project_1","revision":"2"}',
  ],
  ["project.page.moved", '{"pageId":"page_1","projectId":"project_1"}'],
  [
    "secret.requested",
    `{"itemId":"inbox_${"a".repeat(32)}","name":"deploy_key","sessionId":"session_1"}`,
  ],
  ["secret.set", '{"actorId":"person_1","name":"deploy_key"}'],
  [
    "secret.used",
    '{"method":"GET","name":"deploy_key","origin":"https://api.example.com","outcome":"responded","sessionId":"session_1","status":200}',
  ],
  [
    "session.attached",
    '{"holder":"external","nativeId":"native_1","reason":"attach","runtime":"claude-code","sessionId":"session_1"}',
  ],
  [
    "session.detached",
    '{"holder":"maia","nativeId":"native_1","reason":"detach","runtime":"codex-cli","sessionId":"session_1"}',
  ],
  [
    "session.setup.completed",
    `{"sessionId":"session_1","setupDigest":"${"a".repeat(64)}","state":"succeeded"}`,
  ],
  ["session.status.changed", '{"from":null,"to":"idle"}'],
  [
    "session.teardown.completed",
    '{"reasonCode":"unconfirmed","sessionId":"session_1","state":"skipped"}',
  ],
  [
    "trigger.cancelled",
    `{"sessionId":"session_1","state":"cancelled","triggerIds":["trg_${"a".repeat(32)}"]}`,
  ],
  [
    "trigger.created",
    `{"sessionId":"session_1","state":"armed","triggerIds":["trg_${"a".repeat(32)}"]}`,
  ],
  [
    "trigger.expired",
    `{"sessionId":"session_1","state":"expired","triggerIds":["trg_${"a".repeat(32)}"]}`,
  ],
  [
    "trigger.failed",
    `{"sessionId":"session_1","state":"failed","triggerIds":["trg_${"a".repeat(32)}"]}`,
  ],
  [
    "trigger.fired",
    `{"sessionId":"session_1","state":"fired","topic":"due","triggerIds":["trg_${"a".repeat(32)}"]}`,
  ],
  ["update.done", '{"to":"1.2.0","updateId":"update_1"}'],
  [
    "update.rolled_back",
    '{"from":"1.2.0","reason":"not_ready","to":"1.1.0","updateId":"update_1"}',
  ],
  ["update.started", '{"from":"1.1.0","to":"1.2.0","updateId":"update_1"}'],
  [ACTIVITY_KIND, '{"from":null,"to":"idle"}'],
]);

/** A payload every registered kind accepts. */
const payloadOf = (kind: string): string => OWN_PAYLOAD_JSON.get(kind) ?? "{}";

const append = (payloadJson: string): void => {
  appendEvent(openJournal(), {
    ...base,
    aggregateSequence: 1n,
    aggregateType: "session-activity",
    kind: ACTIVITY_KIND,
    payloadJson,
  });
};

const count = (database: DatabaseSync): number =>
  Number(database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n);

describe("appendEvent", () => {
  describe("session.activity.changed", () => {
    it.each([
      '{"from":null,"to":"stopped"}',
      '{"from":"working","to":"idle"}',
      '{"from":"idle","to":"waiting_approval","approvalId":"approval_1"}',
      '{"from":"waiting_approval","to":"waiting_approval","approvalId":"approval_2"}',
    ])("accepts %s", (payloadJson) => {
      expect(() => {
        append(payloadJson);
      }).not.toThrow();
    });

    it.each([
      ["a value that is not an activity", '{"from":null,"to":"running"}'],
      ["a missing to", '{"from":null}'],
      ["a missing from", '{"to":"idle"}'],
      [
        "an approval ID without waiting_approval",
        '{"from":null,"to":"idle","approvalId":"approval_1"}',
      ],
      [
        "waiting_approval without an approval ID",
        '{"from":"idle","to":"waiting_approval"}',
      ],
      ["an unchanged activity", '{"from":"idle","to":"idle"}'],
      ["an extra field", '{"from":null,"to":"idle","extra":1}'],
      [
        "an oversized approval ID",
        `{"from":null,"to":"waiting_approval","approvalId":"${"a".repeat(129)}"}`,
      ],
    ])("rejects %s", (_name, payloadJson) => {
      expect(() => {
        append(payloadJson);
      }).toThrow(/does not match its schema|not a valid event|size cap/u);
    });
  });

  it("registers a 256-byte cap that no valid activity payload can reach", () => {
    const registration = EVENT_KIND_REGISTRY.find(
      (entry) => entry.kind === ACTIVITY_KIND,
    );
    expect(registration?.maxPayloadBytes).toBe(256);
    const largest = JSON.stringify({
      approvalId: "a".repeat(128),
      from: "waiting_approval",
      to: "waiting_approval",
    });
    expect(Buffer.byteLength(largest)).toBeLessThan(256);
  });

  it("appends every registered kind with its source and the time of recorded_at", () => {
    const database = openJournal();
    EVENT_KIND_REGISTRY.forEach((entry, index) => {
      const appended = appendEvent(database, {
        ...base,
        aggregateId: `a${String(index)}`,
        aggregateSequence: 1n,
        kind: entry.kind,
        payloadJson: payloadOf(entry.kind),
        version: entry.version,
      });
      expect(appended.sequence).toBe(BigInt(index + 1));
    });
    const rows = database
      .prepare(
        "SELECT source, event_type AS kind, ts_ms AS timestamp, command_id AS command FROM domain_events",
      )
      .all();
    expect(rows).toHaveLength(EVENT_KIND_REGISTRY.length);
    rows.forEach(({ command, kind, source, timestamp }, index) => {
      expect(kind).toBe(EVENT_KIND_REGISTRY[index]?.kind);
      expect(source).toBe(EVENT_KIND_REGISTRY[index]?.source);
      expect(timestamp).toBe(Date.parse(at));
      expect(command).toBeNull();
    });
  });

  it("fails an unregistered kind and an oversize payload without writing", () => {
    const database = openJournal();
    expect(() =>
      appendEvent(database, {
        ...base,
        aggregateSequence: 1n,
        kind: "session.invented",
      }),
    ).toThrow(/has no registration/u);
    expect(() =>
      appendEvent(database, {
        ...base,
        aggregateSequence: 1n,
        payloadJson: JSON.stringify({ x: "x".repeat(MAX_EVENT_PAYLOAD_BYTES) }),
      }),
    ).toThrow(/size cap|not a valid event/u);
    expect(count(database)).toBe(0);
  });

  it("rejects an unregistered version, a bad timestamp and a non-object payload", () => {
    const database = openJournal();
    const bad = [
      { version: 2 },
      { version: 0 },
      { recordedAt: "later" },
      { recordedAt: "2026-10-30T10:00:00Z" },
      { payloadJson: "[]" },
      { payloadJson: '"text"' },
      { payloadJson: "null" },
      { payloadJson: "{not json" },
    ];
    bad.forEach((override) => {
      expect(() =>
        appendEvent(database, { ...base, aggregateSequence: 1n, ...override }),
      ).toThrow(/no registered version|not a valid|not valid JSON/u);
    });
    expect(count(database)).toBe(0);
  });

  it("stores the decoded payload and returns the subject's new revision", () => {
    const database = openJournal();
    const appended = appendEvent(database, {
      ...base,
      aggregateSequence: 7n,
      payloadJson: ' { "a" : 1 } ',
    });
    expect(appended.revision).toBe(7n);
    expect(
      database.prepare("SELECT payload_json AS p FROM domain_events").get()?.p,
    ).toBe('{"a":1}');
  });

  it("aborts a raw insert on a guarded connection and still appends", () => {
    const database = openJournal();
    guardJournal(database);
    const raw = (): unknown =>
      database
        .prepare(
          `INSERT INTO domain_events(event_id, source, event_type, ts_ms, recorded_at,
             aggregate_type, aggregate_id, aggregate_sequence, payload_json)
           VALUES ('event_${"0".repeat(26)}', 'session', 'session.created', 1, ?, 's', 's', 1, '{}')`,
        )
        .run(at);
    expect(raw).toThrow(/accepts events\.append writes alone/u);
    expect(count(database)).toBe(0);
    expect(
      appendEvent(database, { ...base, aggregateSequence: 1n }).revision,
    ).toBe(1n);
    expect(raw).toThrow(/accepts events\.append writes alone/u);
    expect(count(database)).toBe(1);
  });

  it("issues distinct sorted IDs from two connections on one WAL database", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-event-two-"));
    try {
      const path = join(directory, "node.sqlite");
      const first = openJournal(path);
      const second = new DatabaseSync(path);
      configureDatabase(second);
      // Same millisecond throughout: A, B, A, B, A.
      const ids = [first, second, first, second, first].map(
        (connection, index) =>
          appendEvent(connection, {
            ...base,
            aggregateId: `s${String(index)}`,
            aggregateSequence: 1n,
          }).id,
      );
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual([...ids].sort());
      first.close();
      second.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("issues IDs that sort in sequence order, also across a clock step back", () => {
    const database = openJournal();
    const times = [
      "2026-10-30T10:00:05.000Z",
      "2026-10-30T10:00:01.000Z",
      "2026-10-30T10:00:05.000Z",
      "2026-10-30T10:00:09.000Z",
    ];
    const ids = times.map(
      (recordedAt, index) =>
        appendEvent(database, {
          ...base,
          aggregateSequence: BigInt(index + 1),
          recordedAt,
        }).id,
    );
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reseeds after a restart from the newest row and from the stored last ID", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-event-append-"));
    try {
      const path = join(directory, "node.sqlite");
      const first = openJournal(path);
      const old = appendEvent(first, { ...base, aggregateSequence: 1n }).id;
      first.close();
      const second = new DatabaseSync(path);
      // A prune removed the row, so the stored last ID alone remembers it.
      second
        .prepare("UPDATE event_journal_meta SET last_event_id = ?")
        .run(`event_${"7".repeat(26)}`);
      second.exec("DELETE FROM domain_events");
      const next = appendEvent(second, { ...base, aggregateSequence: 2n }).id;
      expect(next > old).toBe(true);
      expect(next > `event_${"7".repeat(26)}`).toBe(true);
      expect(decodeEventId(next)).toBeDefined();
      second.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

// Printed for `pnpm metrics`; the bound is a generous ceiling and the catalog holds the budget.
const EVENTS = 2000;
const P95_CEILING_MILLISECONDS = 20;

const percentile95 = (samples: readonly number[]): number =>
  samples.toSorted((left, right) => left - right)[
    Math.ceil(0.95 * samples.length) - 1
  ] ?? Number.NaN;

const sessionWrite = (sequence: number) => ({
  actorId: "actor_local",
  aggregateId: "session_one",
  aggregateType: "session",
  commandId: `command_${String(sequence)}`,
  eventPayloadJson: JSON.stringify({ name: "session", revision: 1 }),
  eventType: "session.renamed",
  expectedRevision: BigInt(sequence - 1),
  method: "session.update",
  requestDigest: "0".repeat(64),
  resultJson: "{}",
  targetId: "session_one",
  targetType: "session",
});

const timed = (run: () => void): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

/** Page bytes of the journal table and its indexes, minus payload bytes, per row. */
const measuredRowOverhead = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      `SELECT
         (SELECT sum(pgsize) FROM dbstat WHERE name IN (
            SELECT name FROM sqlite_master WHERE tbl_name = 'domain_events'))
           AS pages,
         row_count AS rows, payload_bytes AS payload
       FROM event_journal_meta`,
    )
    .get();
  return (Number(row?.pages) - Number(row?.payload)) / Number(row?.rows);
};

const READS = 200;

/** Each 100-event page starts from a cursor the previous timed read did not issue. */
const timedReads = (database: DatabaseSync): number[] => {
  const key = randomBytes(32);
  const context = {
    key,
    now: at,
    visibleKinds: new Set([base.kind]),
  };
  return Array.from({ length: READS }, (_, index) => {
    const since = readEvents(database, context, {
      limit: 1,
      since: String(index * 10),
    });
    if (since.status !== "ok") throw new Error("The benchmark cursor reset.");
    return timed(() => {
      readEvents(database, context, { since: since.next });
    });
  });
};

describe("event append overhead", () => {
  it.runIf(process.env.MAIA_NODE_RUN_EVENT_BENCHMARK === "1")(
    "writes one event per Session write on a file database",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "maia-event-bench-"));
      try {
        const database = openJournal(join(directory, "node.sqlite"));
        const pragma = (name: string): number =>
          Number(
            Object.values(database.prepare(`PRAGMA ${name}`).get() ?? {})[0],
          );
        const before = pragma("page_count");
        const sequences = Array.from(
          { length: EVENTS },
          (_, index) => index + 1,
        );
        // A Session write: command receipt, event and revision in one transaction.
        const writes = sequences.map((sequence) =>
          timed(() => {
            commitCommand(database, sessionWrite(sequence), at);
          }),
        );
        database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        const bytesPerEvent =
          ((pragma("page_count") - before) * pragma("page_size")) / EVENTS;
        const rowOverheadBytes = measuredRowOverhead(database);
        // The append alone, inside a transaction, for the breakdown.
        const appends = sequences.map((sequence) => {
          database.exec("BEGIN IMMEDIATE");
          const elapsed = timed(() => {
            appendEvent(database, {
              ...base,
              aggregateId: "bare",
              aggregateSequence: BigInt(sequence),
            });
          });
          database.exec("COMMIT");
          return elapsed;
        });
        const reads = timedReads(database);
        process.stdout.write(
          `${JSON.stringify({
            appendP95Ms: percentile95(writes),
            bareAppendP95Ms: percentile95(appends),
            bytesPerEvent,
            events: EVENTS,
            readP95Ms: percentile95(reads),
            rowOverheadBytes,
          })}\n`,
        );
        expect(percentile95(writes)).toBeLessThanOrEqual(
          P95_CEILING_MILLISECONDS,
        );
        expect(percentile95(reads)).toBeLessThanOrEqual(
          P95_CEILING_MILLISECONDS,
        );
        database.close();
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
