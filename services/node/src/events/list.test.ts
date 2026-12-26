import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { makeMigratedTestDatabase } from "../testing/database/index.js";

import {
  appendEvent,
  journalHead,
  listAggregateEventsPage,
  listKindEventsBetween,
  readLatestAggregateEvent,
} from "./index.js";
import { pruneOldest } from "./retention/index.js";

const start = Date.parse("2026-10-31T10:00:00.000Z");
const at = (second: number): string =>
  new Date(start + second * 1000).toISOString();

const journalWithEvents = (count: number): DatabaseSync => {
  const database = makeMigratedTestDatabase(at(0));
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

it("reads the latest matching retained aggregate event, and none when no match remains", () => {
  const database = journalWithEvents(5);
  const input = { ...identity, eventType: "session.created" };
  appendEvent(database, {
    aggregateId: "a",
    aggregateSequence: 6n,
    aggregateType: "session",
    kind: "session.renamed",
    payloadJson: "{}",
    recordedAt: at(5),
    version: 1,
  });
  expect(readLatestAggregateEvent(database, input)).toMatchObject({
    aggregateSequence: "5",
    eventType: "session.created",
    recordedAt: at(4),
  });
  expect(
    readLatestAggregateEvent(database, { ...input, aggregateId: "other" }),
  ).toBeUndefined();
  pruneBefore(database, 100);
  expect(readLatestAggregateEvent(database, input)).toBeUndefined();
});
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

type KindSubject = {
  readonly kind: "session.activity.changed" | "session.status.changed";
  readonly sequence: bigint;
  readonly subject: string;
};

const appendKind = (database: DatabaseSync, event: KindSubject) =>
  appendEvent(database, {
    aggregateId: event.subject,
    aggregateSequence: event.sequence,
    aggregateType:
      event.kind === "session.status.changed"
        ? "session-status"
        : "session-activity",
    kind: event.kind,
    payloadJson: '{"from":null,"to":"idle"}',
    recordedAt: at(0),
    version: 1,
  });

describe("listKindEventsBetween", () => {
  it("lists the events of one kind between two positions, newest first, with their subjects", () => {
    const database = journalWithEvents(0);
    const status = "session.status.changed";
    const first = appendKind(database, {
      kind: status,
      sequence: 1n,
      subject: "session_a",
    });
    const second = appendKind(database, {
      kind: status,
      sequence: 2n,
      subject: "session_b",
    });
    appendKind(database, {
      kind: "session.activity.changed",
      sequence: 1n,
      subject: "session_c",
    });
    const third = appendKind(database, {
      kind: status,
      sequence: 3n,
      subject: "session_d",
    });
    expect(
      listKindEventsBetween(database, {
        after: 0n,
        kind: status,
        upTo: journalHead(database),
      }),
    ).toEqual([
      {
        eventId: third.id,
        payloadSessionId: "",
        recordedAt: at(0),
        subjectId: "session_d",
      },
      {
        eventId: second.id,
        payloadSessionId: "",
        recordedAt: at(0),
        subjectId: "session_b",
      },
      {
        eventId: first.id,
        payloadSessionId: "",
        recordedAt: at(0),
        subjectId: "session_a",
      },
    ]);
    expect(
      listKindEventsBetween(database, {
        after: first.sequence,
        kind: status,
        upTo: second.sequence,
      }).map((event) => event.eventId),
    ).toEqual([second.id]);
  });

  it("names the Session a payload carries beside the subject it happened to", () => {
    const database = journalWithEvents(0);
    const requested = appendEvent(database, {
      aggregateId: "approval_1",
      aggregateSequence: 1n,
      aggregateType: "approval",
      kind: "approval.requested",
      payloadJson:
        '{"approvalId":"approval_1","kind":"command","sessionId":"session_own","status":"pending","turnId":"turn_1"}',
      recordedAt: at(0),
      version: 1,
    });
    expect(
      listKindEventsBetween(database, {
        after: 0n,
        kind: "approval.requested",
        upTo: journalHead(database),
      }),
    ).toEqual([
      {
        eventId: requested.id,
        payloadSessionId: "session_own",
        recordedAt: at(0),
        subjectId: "approval_1",
      },
    ]);
  });

  it("lists nothing once the position has reached the journal's head, or for a kind with no events", () => {
    const database = journalWithEvents(0);
    appendKind(database, {
      kind: "session.status.changed",
      sequence: 1n,
      subject: "session_a",
    });
    const upTo = journalHead(database);
    expect(
      listKindEventsBetween(database, {
        after: upTo,
        kind: "session.status.changed",
        upTo,
      }),
    ).toEqual([]);
    expect(
      listKindEventsBetween(database, {
        after: 0n,
        kind: "session.activity.changed",
        upTo,
      }),
    ).toEqual([]);
  });
});
