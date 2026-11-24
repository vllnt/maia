import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { appendEvent } from "../events/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import type { RoutineRequest } from "./contract.js";
import {
  claimDueFires,
  failStaleLaunches,
  recordRequestedFire,
  settleFire,
} from "./fires.js";
import {
  claimFirst,
  completeTurn,
  confirmRequest,
  conflict,
  count,
  create,
  firesRecorded,
  nextFireAt,
  preview,
  run,
  seedTurn,
  tick,
  transition,
} from "./testing/store-fixture.js";

const EVENT_KIND = "session.status.changed";
type EventKind = "session.activity.changed" | "session.status.changed";
let eventSequence = 0n;

/** Appends one Session event to the journal as the Node does, on `sessionId`'s subject, and returns its ID and time. */
const appendSessionEvent = (
  database: DatabaseSync,
  sessionId: string,
  kind: EventKind = EVENT_KIND,
): { readonly id: string; readonly recordedAt: string } => {
  const recordedAt = tick();
  const { id } = appendEvent(database, {
    aggregateId: sessionId,
    aggregateSequence: ++eventSequence,
    aggregateType:
      kind === "session.status.changed" ? "session-status" : "session-activity",
    kind,
    payloadJson: '{"from":null,"to":"idle"}',
    recordedAt,
    version: 1,
  });
  return { id, recordedAt };
};

/** Appends an `approval.requested` event as the Node does: on the approval's subject, with the Session it waits in named in its payload. */
const appendApprovalRequested = (
  database: DatabaseSync,
  sessionId: string,
): { readonly id: string; readonly recordedAt: string } => {
  const recordedAt = tick();
  const sequence = ++eventSequence;
  const approvalId = `approval_${String(sequence)}`;
  const { id } = appendEvent(database, {
    aggregateId: approvalId,
    aggregateSequence: sequence,
    aggregateType: "approval",
    kind: "approval.requested",
    payloadJson: JSON.stringify({
      approvalId,
      kind: "command",
      sessionId,
      status: "pending",
      turnId: "turn_1",
    }),
    recordedAt,
    version: 1,
  });
  return { id, recordedAt };
};

const runs = (
  database: DatabaseSync,
  parameters: Extract<RoutineRequest, { method: "routine.runs" }>["parameters"],
) => {
  const result = run(database, { method: "routine.runs", parameters });
  if (result.method !== "routine.runs") throw new Error("runs");
  return result;
};

/** The fire IDs recorded so far, newest first. */
const fireIdsNewestFirst = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      "SELECT fire_id AS fireId FROM routine_fires ORDER BY sequence DESC",
    )
    .all()
    .map((row) => String(row.fireId));

/** 1 when every event routine has read the journal up to its newest event. */
const cursorsAtHead = (database: DatabaseSync): unknown =>
  count(
    database,
    `SELECT COUNT(*) = 0 AS value FROM routines WHERE event_kind IS NOT NULL
       AND event_cursor <> (SELECT seq FROM sqlite_sequence WHERE name = 'domain_events')`,
  );

const eventSchedule = { event: EVENT_KIND } as const;

type EventFireRow = {
  readonly eventId: string;
  readonly missed: number;
  readonly outcome: string;
  readonly reason: string;
  readonly scheduledAt: string;
  readonly triggerKind: string;
};

const eventFires = (database: DatabaseSync): readonly EventFireRow[] =>
  database
    .prepare(
      `SELECT COALESCE(event_id, '') AS eventId, COALESCE(missed, 0) AS missed, outcome,
         COALESCE(reason, '') AS reason, scheduled_at AS scheduledAt,
         trigger_kind AS triggerKind
       FROM routine_fires WHERE trigger_kind = 'event' ORDER BY sequence`,
    )
    .all()
    .map((row) => ({
      eventId: String(row.eventId),
      missed: Number(row.missed),
      outcome: String(row.outcome),
      reason: String(row.reason),
      scheduledAt: String(row.scheduledAt),
      triggerKind: String(row.triggerKind),
    }));

/** The fires the scheduler claims to launch on one tick. */
const claimEvents = (database: DatabaseSync) =>
  claimDueFires(database, tick(), 32).claimed;

/** Settles a claimed fire as a finished turn in `sessionId`, so the next fire does not overlap it. */
const finishFire = (
  database: DatabaseSync,
  fireId: string,
  sessionId: string,
): void => {
  seedTurn(database, {
    sessionId,
    state: "completed",
    turnId: `turn_${sessionId}`,
  });
  settleFire(database, {
    fireId,
    now: tick(),
    settlement: {
      outcome: "started",
      sessionId,
      turnId: `turn_${sessionId}`,
    },
  });
};

describe("routine store", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  describe("event schedule", () => {
    it("previews an event routine with no fire times and creates it at the journal head, so history never fires", () => {
      appendSessionEvent(database, "session_old_1");
      appendSessionEvent(database, "session_old_2");
      const previewed = preview(database, "command_event_create", {
        schedule: eventSchedule,
      });
      expect(previewed.schedule).toEqual(eventSchedule);
      expect(previewed.nextFires).toEqual([]);
      const created = run(database, confirmRequest(previewed));
      if (created.method !== "routine.create.confirm") throw new Error("shape");
      expect(created.routine).toMatchObject({
        schedule: eventSchedule,
        state: "active",
      });
      expect(created.routine.nextFireAt).toBeUndefined();
      expect(cursorsAtHead(database)).toBe(1);
      expect(claimEvents(database)).toEqual([]);
      expect(firesRecorded(database)).toBe(0);
    });

    it("refuses an event kind the registry does not name and records nothing", () => {
      expect(() =>
        preview(database, "command_event_unknown", {
          schedule: { event: "no.such.kind" },
        }),
      ).toThrow(expect.objectContaining({ code: "routine_event_unknown" }));
      expect(count(database, "SELECT COUNT(*) AS value FROM routines")).toBe(0);
    });

    it("records one fire for the newest of several new events, folds the earlier ones in, and never fires twice for them", () => {
      const { routine } = create(database, "command_event_fold", {
        schedule: eventSchedule,
      });
      appendSessionEvent(database, "session_a");
      appendSessionEvent(database, "session_b");
      const newest = appendSessionEvent(database, "session_c");
      appendSessionEvent(database, "session_d", "session.activity.changed");
      const claimed = claimEvents(database);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]).toMatchObject({
        routineId: routine.id,
        scheduledAt: newest.recordedAt,
      });
      expect(eventFires(database)).toEqual([
        {
          eventId: newest.id,
          missed: 2,
          outcome: "launching",
          reason: "",
          scheduledAt: newest.recordedAt,
          triggerKind: "event",
        },
      ]);
      expect(cursorsAtHead(database)).toBe(1);
      expect(claimEvents(database)).toEqual([]);
      expect(eventFires(database)).toHaveLength(1);
    });

    it("reads only events of its kind", () => {
      create(database, "command_event_kind", { schedule: eventSchedule });
      appendSessionEvent(database, "session_a", "session.activity.changed");
      expect(claimEvents(database)).toEqual([]);
      expect(firesRecorded(database)).toBe(0);
      expect(cursorsAtHead(database)).toBe(1);
    });

    it.each(["session.status.changed", "session.activity.changed"] as const)(
      "never fires on %s events of a Session its own fires created",
      (kind) => {
        create(database, "command_event_loop", { schedule: { event: kind } });
        appendSessionEvent(database, "session_outside", kind);
        const [first] = claimEvents(database);
        if (first === undefined) throw new Error("claim");
        finishFire(database, first.fireId, "session_own");
        appendSessionEvent(database, "session_own", kind);
        appendSessionEvent(database, "session_own", kind);
        expect(claimEvents(database)).toEqual([]);
        expect(eventFires(database)).toHaveLength(1);
        const other = appendSessionEvent(database, "session_other", kind);
        expect(claimEvents(database)).toHaveLength(1);
        expect(eventFires(database).at(-1)).toMatchObject({
          eventId: other.id,
          missed: 0,
          outcome: "launching",
        });
      },
    );

    it("never fires on an event of another subject whose payload names a Session its own fires created", () => {
      create(database, "command_event_payload", {
        schedule: { event: "approval.requested" },
      });
      appendApprovalRequested(database, "session_outside");
      const [first] = claimEvents(database);
      if (first === undefined) throw new Error("claim");
      finishFire(database, first.fireId, "session_own");
      appendApprovalRequested(database, "session_own");
      appendApprovalRequested(database, "session_own");
      expect(claimEvents(database)).toEqual([]);
      expect(eventFires(database)).toHaveLength(1);
      expect(cursorsAtHead(database)).toBe(1);
      const other = appendApprovalRequested(database, "session_other");
      expect(claimEvents(database)).toHaveLength(1);
      expect(eventFires(database).at(-1)).toMatchObject({
        eventId: other.id,
        missed: 0,
        outcome: "launching",
      });
    });

    it("records nothing while the previous fire is launching or its turn runs, then folds the waiting events into one fire", () => {
      create(database, "command_event_overlap", { schedule: eventSchedule });
      appendSessionEvent(database, "session_one");
      const [first] = claimEvents(database);
      if (first === undefined) throw new Error("claim");
      appendSessionEvent(database, "session_two");
      appendSessionEvent(database, "session_three");
      expect(claimEvents(database)).toEqual([]);
      expect(eventFires(database)).toHaveLength(1);
      seedTurn(database, {
        sessionId: "session_own",
        state: "running",
        turnId: "turn_own",
      });
      settleFire(database, {
        fireId: first.fireId,
        now: tick(),
        settlement: {
          outcome: "started",
          sessionId: "session_own",
          turnId: "turn_own",
        },
      });
      const newest = appendSessionEvent(database, "session_four");
      expect(claimEvents(database)).toEqual([]);
      expect(claimEvents(database)).toEqual([]);
      expect(eventFires(database)).toHaveLength(1);
      expect(cursorsAtHead(database)).toBe(0);
      completeTurn(database, "turn_own");
      expect(claimEvents(database)).toHaveLength(1);
      expect(eventFires(database)).toMatchObject([
        { outcome: "started" },
        { eventId: newest.id, missed: 2, outcome: "launching" },
      ]);
      expect(cursorsAtHead(database)).toBe(1);
      expect(claimEvents(database)).toEqual([]);
      expect(eventFires(database)).toHaveLength(2);
    });

    it("claims no more event fires than the tick's limit and leaves the rest for the next tick", () => {
      create(database, "command_event_limit_1", { schedule: eventSchedule });
      create(database, "command_event_limit_2", { schedule: eventSchedule });
      const event = appendSessionEvent(database, "session_limit");
      expect(claimDueFires(database, tick(), 1).claimed).toHaveLength(1);
      expect(cursorsAtHead(database)).toBe(0);
      expect(claimDueFires(database, tick(), 1).claimed).toHaveLength(1);
      expect(cursorsAtHead(database)).toBe(1);
      expect(eventFires(database).map((fire) => fire.eventId)).toEqual([
        event.id,
        event.id,
      ]);
    });

    it("waits for a webhook fire to settle, and never claims its own event fire as a requested one", () => {
      const { routine } = create(database, "command_event_webhook", {
        schedule: eventSchedule,
      });
      const webhook = recordRequestedFire(database, {
        expectedRevision: routine.revision,
        fireId: `fire_${"7".repeat(32)}`,
        kind: "webhook",
        now: tick(),
        routine,
      });
      const waiting = appendSessionEvent(database, "session_waiting");
      expect(claimEvents(database).map((fire) => fire.fireId)).toEqual([
        webhook.id,
      ]);
      expect(eventFires(database)).toEqual([]);
      expect(cursorsAtHead(database)).toBe(0);
      finishFire(database, webhook.id, "session_webhook");
      const [eventFire] = claimEvents(database);
      expect(eventFire).toMatchObject({ scheduledAt: waiting.recordedAt });
      expect(claimDueFires(database, tick(), 32)).toEqual({
        claimed: [],
        failed: [],
      });
      const { routine: other } = create(database, "command_event_webhook_2");
      const requested = recordRequestedFire(database, {
        expectedRevision: other.revision,
        fireId: `fire_${"8".repeat(32)}`,
        kind: "webhook",
        now: tick(),
        routine: other,
      });
      expect(failStaleLaunches(database, tick())).toBe(1);
      expect(eventFires(database)).toMatchObject([
        { outcome: "failed", reason: "outcome_unknown" },
      ]);
      expect(
        count(
          database,
          `SELECT COUNT(*) AS value FROM routine_fires WHERE fire_id = '${requested.id}'
             AND outcome = 'launching' AND claimed_at IS NULL`,
        ),
      ).toBe(1);
    });

    it("reads nothing while paused, and a resume starts at the journal head without replaying the pause", () => {
      const { routine } = create(database, "command_event_pause", {
        schedule: eventSchedule,
      });
      const paused = transition(database, "routine.pause", {
        commandId: "command_event_pause_pause",
        expectedRevision: routine.revision,
        routineId: routine.id,
      });
      appendSessionEvent(database, "session_during_pause");
      expect(claimEvents(database)).toEqual([]);
      expect(firesRecorded(database)).toBe(0);
      const resumed = transition(database, "routine.resume", {
        commandId: "command_event_pause_resume",
        expectedRevision: paused.routine.revision,
        routineId: routine.id,
      });
      expect(resumed.routine.state).toBe("active");
      expect(resumed.routine.nextFireAt).toBeUndefined();
      expect(cursorsAtHead(database)).toBe(1);
      expect(claimEvents(database)).toEqual([]);
      const later = appendSessionEvent(database, "session_after_resume");
      expect(claimEvents(database)).toHaveLength(1);
      expect(eventFires(database)).toMatchObject([
        { eventId: later.id, missed: 0 },
      ]);
    });
  });

  describe("runs", () => {
    it("E3: lists every routine's fires newest first, pages by cursor and filters by routine", () => {
      const first = create(database, "command_runs_1").routine;
      create(database, "command_runs_2");
      claimDueFires(database, "2026-10-02T00:00:00.000Z", 32);
      claimDueFires(database, "2026-10-02T00:15:00.000Z", 32);
      const ids = fireIdsNewestFirst(database);
      expect(ids).toHaveLength(4);
      const all = runs(database, { limit: 10 });
      expect(all.items.map((fire) => fire.id)).toEqual(ids);
      expect(all.nextCursor).toBeUndefined();
      const page = runs(database, { limit: 3 });
      expect(page.items.map((fire) => fire.id)).toEqual(ids.slice(0, 3));
      if (page.nextCursor === undefined) throw new Error("cursor");
      const rest = runs(database, { afterCursor: page.nextCursor, limit: 3 });
      expect(rest.items.map((fire) => fire.id)).toEqual(ids.slice(3));
      expect(rest.nextCursor).toBeUndefined();
      const only = runs(database, { limit: 10, routineId: first.id });
      expect(only.items).toHaveLength(2);
      expect(only.items.every((fire) => fire.routineId === first.id)).toBe(
        true,
      );
    });

    it("carries each run's outcome, time, trigger and Session link", () => {
      create(database, "command_runs_link");
      const fire = claimFirst(database, nextFireAt(database));
      finishFire(database, fire.fireId, "session_run");
      expect(runs(database, { limit: 10 }).items).toEqual([
        expect.objectContaining({
          id: fire.fireId,
          outcome: "started",
          recordedAt: expect.any(String),
          scheduledAt: fire.scheduledAt,
          sessionId: "session_run",
          triggerKind: "cron",
          turnId: "turn_session_run",
          turnState: "completed",
        }),
      ]);
    });

    it("lists an event run with the event it consumed", () => {
      create(database, "command_runs_event", { schedule: eventSchedule });
      const event = appendSessionEvent(database, "session_trigger");
      claimEvents(database);
      expect(runs(database, { limit: 10 }).items).toEqual([
        expect.objectContaining({
          eventId: event.id,
          outcome: "launching",
          triggerKind: "event",
        }),
      ]);
    });

    it("lists nothing for a routine with no fires and refuses an unknown routine or a bad cursor", () => {
      const { routine } = create(database, "command_runs_empty");
      expect(runs(database, { limit: 10, routineId: routine.id })).toEqual({
        items: [],
        method: "routine.runs",
      });
      expect(() =>
        runs(database, {
          limit: 10,
          routineId: `routine_${"0".repeat(32)}`,
        }),
      ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
      expect(() =>
        runs(database, { afterCursor: "cursor_0", limit: 10 }),
      ).toThrow(conflict);
    });
  });
});
