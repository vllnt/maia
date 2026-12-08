import type { DatabaseSync } from "node:sqlite";

import { it as effectIt } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { postInboxItem } from "../../../inbox/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import { createSession } from "../index.js";
import { listSessions, sessionCreateRequestDigest } from "../record/index.js";

import { makeSessionTriageDatabaseOperations } from "./operations.js";
import { readSessionTriage } from "./read.js";
import {
  clearSessionSnooze,
  markSessionRead,
  sessionTriageRequestDigest,
  setSessionSnooze,
} from "./triage.js";

const PERSON = "actor_local_user";
const OTHER = "actor_other";
const at = (minutes: number) =>
  new Date(Date.parse(sessionTestRecordedAt) + minutes * 60_000).toISOString();

const create = (database: DatabaseSync, index: number) => {
  const parameters = {
    commandId: `command_create_${String(index)}`,
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  return createSession(
    database,
    {
      actorId: PERSON,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session.id;
};

const appendRecord = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
) => {
  database
    .prepare(
      `INSERT INTO session_stream_records(session_id, sequence, record_type,
        turn_id, item_id, epoch, record_json, recorded_at)
      VALUES (?, 1, 'item.completed', 'turn_1', 'item_1', 'epoch_1', '{}', ?)`,
    )
    .run(sessionId, recordedAt);
};

type When = { readonly actorId?: string; readonly minutes: number };

const triageOf = (
  database: DatabaseSync,
  sessionId: string,
  { actorId = PERSON, minutes }: When,
) =>
  readSessionTriage(database, {
    actorId,
    now: at(minutes),
    sessionIds: [sessionId],
  }).get(sessionId);

const mark = (
  database: DatabaseSync,
  sessionId: string,
  { actorId = PERSON, minutes }: When,
) => {
  const parameters = {
    commandId: `command_read_${String(minutes)}`,
    sessionId,
  };
  return markSessionRead(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionTriageRequestDigest(
        "session.read.mark",
        parameters,
      ),
    },
    at(minutes),
  );
};

const snooze = (
  database: DatabaseSync,
  sessionId: string,
  {
    minutes,
    sentAt = minutes,
    until,
  }: When & { readonly sentAt?: number; readonly until: number },
) => {
  const parameters = {
    commandId: `command_snooze_${sessionId}_${String(minutes)}`,
    sessionId,
    until: at(until),
  };
  return setSessionSnooze(
    database,
    {
      actorId: PERSON,
      parameters,
      requestDigest: sessionTriageRequestDigest(
        "session.snooze.set",
        parameters,
      ),
    },
    at(sentAt),
  );
};

const listed = (
  database: DatabaseSync,
  minutes: number,
  {
    reader = PERSON,
    snoozed,
  }: {
    readonly reader?: false | string;
    readonly snoozed?: "exclude" | "only";
  } = {},
) =>
  listSessions(database, snoozed === undefined ? {} : { snoozed }, {
    now: at(minutes),
    ...(reader === false ? {} : { reader }),
    stalledSessionIds: [],
  }).items.map(({ id, snoozedUntil, unread }) => ({
    id,
    snoozedUntil,
    unread,
  }));

describe("a person's Session triage", () => {
  it("marks a Session unread when a record or an item of theirs arrives after their mark", () => {
    const database = makeSessionTestDatabase();
    const sessionId = create(database, 0);
    expect(triageOf(database, sessionId, { minutes: 1 })).toEqual({
      sessionId,
      unread: false,
    });

    appendRecord(database, sessionId, at(2));
    expect(triageOf(database, sessionId, { minutes: 2 })?.unread).toBe(true);

    const read = mark(database, sessionId, { minutes: 3 });
    expect(read).toMatchObject({
      delivery: "new",
      method: "session.read.mark",
      receipt: { actorId: PERSON, target: { id: sessionId, type: "session" } },
      triage: { sessionId, unread: false },
    });
    expect(mark(database, sessionId, { minutes: 3 }).delivery).toBe(
      "duplicate",
    );
    expect(triageOf(database, sessionId, { minutes: 3 })?.unread).toBe(false);

    postInboxItem(
      database,
      {
        kind: "finished_session",
        principalId: PERSON,
        sessionId,
        turnId: "turn_1",
      },
      at(4),
    );
    expect(triageOf(database, sessionId, { minutes: 4 })?.unread).toBe(true);

    // Another person's mark and items are their own.
    expect(
      triageOf(database, sessionId, { actorId: OTHER, minutes: 4 })?.unread,
    ).toBe(true);
    mark(database, sessionId, { actorId: OTHER, minutes: 5 });
    expect(
      triageOf(database, sessionId, { actorId: OTHER, minutes: 5 })?.unread,
    ).toBe(false);
    expect(triageOf(database, sessionId, { minutes: 5 })?.unread).toBe(true);
    database.close();
  });

  it("marks read up to the newest item when it is later than the mark's time", () => {
    const database = makeSessionTestDatabase();
    const sessionId = create(database, 0);
    appendRecord(database, sessionId, at(10));
    expect(mark(database, sessionId, { minutes: 5 }).triage.unread).toBe(false);
    expect(triageOf(database, sessionId, { minutes: 11 })?.unread).toBe(false);
    database.close();
  });

  it("hides a snoozed Session from the person's list until its time, and a question wakes it", () => {
    const database = makeSessionTestDatabase();
    const quiet = create(database, 0);
    const asking = create(database, 1);
    expect(snooze(database, quiet, { minutes: 1, until: 60 }).triage).toEqual({
      sessionId: quiet,
      snoozedUntil: at(60),
      unread: false,
    });
    snooze(database, asking, { minutes: 1, until: 60 });

    const excluded = { snoozed: "exclude" } as const;
    expect(listed(database, 2, excluded)).toEqual([]);
    expect(listed(database, 2, { snoozed: "only" })).toEqual([
      { id: quiet, snoozedUntil: at(60), unread: false },
      { id: asking, snoozedUntil: at(60), unread: false },
    ]);
    // By default the list keeps every Session, snoozed or not.
    expect(listed(database, 2)).toEqual(
      listed(database, 2, { snoozed: "only" }),
    );
    // A list read by no person has snoozed nothing.
    expect(listed(database, 2, { reader: false, snoozed: "only" })).toEqual([]);
    // A Session's own list, and another person's, keep every Session.
    expect(listed(database, 2, { reader: false, ...excluded })).toEqual([
      { id: quiet, snoozedUntil: undefined, unread: undefined },
      { id: asking, snoozedUntil: undefined, unread: undefined },
    ]);
    expect(
      listed(database, 2, { reader: OTHER, ...excluded }).map(({ id }) => id),
    ).toEqual([quiet, asking]);

    postInboxItem(
      database,
      {
        approvalId: "approval_question",
        kind: "question",
        principalId: PERSON,
        sessionId: asking,
        turnId: "turn_1",
      },
      at(3),
    );
    expect(listed(database, 4, excluded)).toEqual([
      { id: asking, snoozedUntil: undefined, unread: true },
    ]);

    // The snooze ends at its exact time.
    expect(listed(database, 59, excluded).map(({ id }) => id)).toEqual([
      asking,
    ]);
    expect(listed(database, 60, excluded).map(({ id }) => id)).toEqual([
      quiet,
      asking,
    ]);
    database.close();
  });

  it("ends a snooze on request, and refuses one whose time has passed", () => {
    const database = makeSessionTestDatabase();
    const sessionId = create(database, 0);
    snooze(database, sessionId, { minutes: 1, until: 60 });
    const parameters = { commandId: "command_unsnooze", sessionId };
    const cleared = clearSessionSnooze(
      database,
      {
        actorId: PERSON,
        parameters,
        requestDigest: sessionTriageRequestDigest(
          "session.snooze.clear",
          parameters,
        ),
      },
      at(2),
    );
    expect(cleared.triage).toEqual({ sessionId, unread: false });
    expect(
      listed(database, 3, { snoozed: "exclude" }).map(({ id }) => id),
    ).toEqual([sessionId]);
    expect(() => snooze(database, sessionId, { minutes: 5, until: 5 })).toThrow(
      /has not passed/u,
    );
    // A retry after its time answers the first receipt, never a refusal.
    const first = snooze(database, sessionId, { minutes: 6, until: 10 });
    const retry = snooze(database, sessionId, {
      minutes: 6,
      sentAt: 20,
      until: 10,
    });
    expect(retry.delivery).toBe("duplicate");
    expect(retry.receipt).toEqual(first.receipt);
    expect(() => mark(database, "session_missing", { minutes: 5 })).toThrow();
    database.close();
  });
});

effectIt.effect("a snooze wakes once the Node's clock reaches its time", () =>
  Effect.gen(function* () {
    const database = makeSessionTestDatabase();
    const sessionId = create(database, 0);
    yield* TestClock.setTime(Date.parse(at(1)));
    const semaphore = yield* Semaphore.make(1);
    const operations = makeSessionTriageDatabaseOperations(database, semaphore);
    const parameters = {
      commandId: "command_snooze_clock",
      sessionId,
      until: at(61),
    };
    yield* operations.setSessionSnooze({
      actorId: PERSON,
      parameters,
      requestDigest: sessionTriageRequestDigest(
        "session.snooze.set",
        parameters,
      ),
    });
    const before = yield* operations.readSessionTriage(PERSON, [sessionId]);
    expect(before.get(sessionId)?.snoozedUntil).toBe(at(61));
    yield* TestClock.adjust("1 hour");
    const after = yield* operations.readSessionTriage(PERSON, [sessionId]);
    expect(after.get(sessionId)).toEqual({ sessionId, unread: false });
    database.close();
  }),
);
