import type { DatabaseSync } from "node:sqlite";

import type { RoutineSchedule } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { appendEvent, pruneOldest } from "../events/index.js";
import { storeConnection } from "../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import type { RoutineRequest } from "./base/index.js";
import {
  claimDueFires,
  failStaleLaunches,
  oldestUnjudgedEvent,
  recordRequestedFire,
  settleFire,
} from "./base/index.js";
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
  settleFire(storeConnection(database), {
    fireId,
    now: tick(),
    settlement: {
      outcome: "started",
      sessionId,
      turnId: `turn_${sessionId}`,
    },
  });
};

const at = "2026-10-03T12:00:00.000Z";
const once: RoutineSchedule = { at };
const everyHalfHour: RoutineSchedule = {
  everyMinutes: 30,
  startsAt: "2026-10-01T09:30:00.000Z",
};

const routineState = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT state, COALESCE(next_fire_at, '') AS next, updated_at AS updatedAt FROM routines",
    )
    .get();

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
      settleFire(storeConnection(database), {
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

    it("fires for a waiting event a prune reached while the previous fire's turn ran", () => {
      create(database, "command_event_prune", { schedule: eventSchedule });
      appendSessionEvent(database, "session_one");
      const [first] = claimEvents(database);
      if (first === undefined) throw new Error("claim");
      const waiting = appendSessionEvent(database, "session_two");
      seedTurn(database, {
        sessionId: "session_own",
        state: "running",
        turnId: "turn_own",
      });
      settleFire(storeConnection(database), {
        fireId: first.fireId,
        now: tick(),
        settlement: {
          outcome: "started",
          sessionId: "session_own",
          turnId: "turn_own",
        },
      });
      appendApprovalRequested(database, "session_other");
      const rows = Number(
        database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n,
      );
      // Everything but the newest row qualifies, the waiting event included, as the Node's prune runs it.
      pruneOldest(
        database,
        {
          cutoffMs: Number.MAX_SAFE_INTEGER,
          limit: rows - 1,
          maxBytes: Number.MAX_SAFE_INTEGER,
        },
        { keepFrom: () => oldestUnjudgedEvent(database) },
      );
      completeTurn(database, "turn_own");
      expect(claimEvents(database)).toHaveLength(1);
      expect(eventFires(database).at(-1)).toMatchObject({
        eventId: waiting.id,
        missed: 0,
        outcome: "launching",
      });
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
      expect(failStaleLaunches(storeConnection(database), tick())).toBe(1);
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

  describe("once schedule", () => {
    it("previews its one fire, creates an active routine and keeps the schedule on read", () => {
      expect(
        preview(database, "command_once", { schedule: once }),
      ).toMatchObject({ nextFires: [at], schedule: once });
      const created = create(database, "command_once_create", {
        schedule: once,
      });
      expect(created.routine).toMatchObject({
        nextFireAt: at,
        schedule: once,
        state: "active",
      });
      expect(
        run(database, {
          method: "routine.show",
          parameters: { routineId: created.routine.id },
        }),
      ).toMatchObject({ routine: { nextFireAt: at, schedule: once } });
    });

    it("fires once at its instant and then disables itself, however often it is claimed", () => {
      const created = create(database, "command_once_fire", {
        schedule: once,
      });
      expect(
        claimDueFires(database, "2026-10-03T11:59:59.999Z", 32).claimed,
      ).toEqual([]);
      expect(claimFirst(database, at).scheduledAt).toBe(at);
      expect(routineState(database)).toMatchObject({
        next: "",
        state: "disabled",
      });
      expect(
        claimDueFires(database, "2026-10-04T00:00:00.000Z", 32).claimed,
      ).toEqual([]);
      expect(firesRecorded(database)).toBe(1);
      expect(
        run(database, {
          method: "routine.show",
          parameters: { routineId: created.routine.id },
        }),
      ).toMatchObject({
        fires: [{ scheduledAt: at }],
        routine: { state: "disabled" },
      });
    });

    it("fires once, late, when the Node was down at its instant", () => {
      create(database, "command_once_late", { schedule: once });
      const [fire, ...rest] = claimDueFires(
        database,
        "2026-10-05T08:00:00.000Z",
        32,
      ).claimed;
      expect(fire?.scheduledAt).toBe(at);
      expect(rest).toEqual([]);
      expect(
        claimDueFires(database, "2026-10-05T08:00:05.000Z", 32).claimed,
      ).toEqual([]);
      expect(firesRecorded(database)).toBe(1);
    });

    it("still fires once when a manual run is unsettled, as a skipped overlap", () => {
      const created = create(database, "command_once_overlap", {
        schedule: once,
      });
      database
        .prepare(
          `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind,
             scheduled_at, outcome, recorded_at, claimed_at, updated_at)
           VALUES (?, ?, 'manual', ?, 'launching', ?, ?, ?)`,
        )
        .run(
          `fire_${"9".repeat(32)}`,
          created.routine.id,
          "2026-10-03T11:00:00.000Z",
          "2026-10-03T11:00:00.000Z",
          "2026-10-03T11:00:00.000Z",
          "2026-10-03T11:00:00.000Z",
        );
      expect(claimDueFires(database, at, 32).claimed).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT outcome, reason FROM routine_fires WHERE trigger_kind = 'cron'",
          )
          .all(),
      ).toEqual([{ outcome: "skipped", reason: "overlap" }]);
      expect(routineState(database)).toMatchObject({ state: "disabled" });
    });

    it("refuses at preview an instant that has passed", () => {
      expect(() =>
        preview(database, "command_once_past", {
          schedule: { at: "2026-10-01T08:00:00.000Z" },
        }),
      ).toThrow(expect.objectContaining({ code: "routine_schedule_invalid" }));
    });

    it("refuses a confirmation after the instant passed, and creates nothing", () => {
      const previewed = preview(database, "command_once_expired", {
        now: "2026-10-01T09:00:00.000Z",
        schedule: { at: "2026-10-01T09:01:00.000Z" },
      });
      expect(() =>
        run(database, confirmRequest(previewed), "2026-10-01T09:01:30.000Z"),
      ).toThrow(expect.objectContaining({ code: "routine_schedule_invalid" }));
      expect(
        run(database, { method: "routine.list", parameters: { limit: 10 } }),
      ).toMatchObject({ items: [] });
    });

    it("refuses to resume a paused routine whose instant passed, and keeps it paused", () => {
      const created = create(database, "command_once_paused", {
        paused: true,
        schedule: { at: "2026-10-01T09:30:00.000Z" },
      });
      expect(() =>
        run(
          database,
          {
            method: "routine.resume",
            parameters: {
              commandId: "command_once_resume_late",
              expectedRevision: "1",
              routineId: created.routine.id,
            },
          },
          "2026-10-01T09:31:00.000Z",
        ),
      ).toThrow(expect.objectContaining({ code: "routine_schedule_invalid" }));
      expect(routineState(database)).toMatchObject({
        next: "",
        state: "paused",
      });
    });

    it("resumes a paused routine whose instant is ahead, on that instant", () => {
      const created = create(database, "command_once_resume", {
        paused: true,
        schedule: once,
      });
      expect(
        transition(database, "routine.resume", {
          commandId: "command_once_resume_ok",
          expectedRevision: "1",
          routineId: created.routine.id,
        }).routine,
      ).toMatchObject({ nextFireAt: at, state: "active" });
    });

    it("binds the instant to the confirmation", () => {
      const request = confirmRequest(
        preview(database, "command_once_bound", { schedule: once }),
      );
      if (request.method !== "routine.create.confirm") throw new Error("shape");
      expect(() =>
        run(database, {
          ...request,
          parameters: {
            ...request.parameters,
            schedule: { at: "2026-10-03T13:00:00.000Z" },
          },
        }),
      ).toThrow(conflict);
      expect(firesRecorded(database)).toBe(0);
    });
  });

  describe("interval schedule", () => {
    it("previews the next three steps from its start", () => {
      expect(
        preview(database, "command_interval", { schedule: everyHalfHour }),
      ).toMatchObject({
        nextFires: [
          "2026-10-01T09:30:00.000Z",
          "2026-10-01T10:00:00.000Z",
          "2026-10-01T10:30:00.000Z",
        ],
        schedule: everyHalfHour,
      });
    });

    it("keeps to its start's grid when a fire runs late, and never fires a slot twice", () => {
      create(database, "command_interval_grid", { schedule: everyHalfHour });
      expect(nextFireAt(database)).toBe("2026-10-01T09:30:00.000Z");
      expect(claimFirst(database, "2026-10-01T09:37:00.000Z")).toMatchObject({
        scheduledAt: "2026-10-01T09:30:00.000Z",
      });
      expect(nextFireAt(database)).toBe("2026-10-01T10:00:00.000Z");
      expect(
        claimDueFires(database, "2026-10-01T09:37:05.000Z", 32).claimed,
      ).toEqual([]);
      expect(firesRecorded(database)).toBe(1);
    });

    it("folds a long outage into one fire at the latest step, then moves on the grid", () => {
      create(database, "command_interval_outage", {
        schedule: everyHalfHour,
      });
      const [fire, ...rest] = claimDueFires(
        database,
        "2026-10-02T09:20:00.000Z",
        32,
      ).claimed;
      expect(fire?.scheduledAt).toBe("2026-10-02T09:00:00.000Z");
      expect(rest).toEqual([]);
      expect(nextFireAt(database)).toBe("2026-10-02T09:30:00.000Z");
      expect(
        database.prepare("SELECT missed FROM routine_fires").get(),
      ).toEqual({ missed: 47 });
    });

    it("skips a step while the previous fire still runs, and fires again once it settles", () => {
      const created = create(database, "command_interval_busy", {
        schedule: everyHalfHour,
      });
      const first = claimFirst(database, "2026-10-01T09:30:00.000Z");
      database
        .prepare(
          "UPDATE routine_fires SET outcome = 'started', session_id = 'session_busy', turn_id = 'turn_busy' WHERE fire_id = ?",
        )
        .run(first.fireId);
      seedTurn(database, {
        sessionId: "session_busy",
        state: "running",
        turnId: "turn_busy",
      });
      expect(
        claimDueFires(database, "2026-10-01T10:00:00.000Z", 32).claimed,
      ).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT outcome, COALESCE(reason, '') AS reason FROM routine_fires ORDER BY sequence",
          )
          .all(),
      ).toEqual([
        { outcome: "started", reason: "" },
        { outcome: "skipped", reason: "overlap" },
      ]);
      expect(nextFireAt(database)).toBe("2026-10-01T10:30:00.000Z");
      database.exec(
        "UPDATE session_turns SET state = 'completed', response_text = 'Done.'",
      );
      expect(
        claimDueFires(database, "2026-10-01T10:30:00.000Z", 32).claimed,
      ).toHaveLength(1);
      expect(created.routine.state).toBe("active");
    });

    it("pauses and resumes on its grid, without catching up the pause", () => {
      const created = create(database, "command_interval_pause", {
        schedule: everyHalfHour,
      });
      const paused = transition(database, "routine.pause", {
        commandId: "command_interval_pause_hold",
        expectedRevision: "1",
        routineId: created.routine.id,
      });
      const resumed = run(
        database,
        {
          method: "routine.resume",
          parameters: {
            commandId: "command_interval_pause_resume",
            expectedRevision: paused.routine.revision,
            routineId: created.routine.id,
          },
        },
        "2026-10-01T10:10:00.000Z",
      );
      expect(resumed).toMatchObject({
        routine: { nextFireAt: "2026-10-01T10:30:00.000Z", state: "active" },
      });
    });

    it("refuses a step below the minimum interval", () => {
      expect(() =>
        preview(database, "command_interval_fast", {
          schedule: { everyMinutes: 4, startsAt: everyHalfHour.startsAt },
        }),
      ).toThrow(
        expect.objectContaining({ code: "routine_interval_too_short" }),
      );
    });

    it("binds the step and the start to the confirmation", () => {
      const request = confirmRequest(
        preview(database, "command_interval_bound", {
          schedule: everyHalfHour,
        }),
      );
      if (request.method !== "routine.create.confirm") throw new Error("shape");
      const forged: readonly RoutineSchedule[] = [
        { ...everyHalfHour, everyMinutes: 45 },
        { ...everyHalfHour, startsAt: "2026-10-01T09:45:00.000Z" },
      ];
      forged.forEach((schedule) => {
        expect(() =>
          run(database, {
            ...request,
            parameters: { ...request.parameters, schedule },
          }),
        ).toThrow(conflict);
      });
      expect(firesRecorded(database)).toBe(0);
    });
  });

  describe("weekday schedule", () => {
    it("claims a weekday time on a weekday and moves a Friday fire to Monday", () => {
      const weekdays: RoutineSchedule = {
        expression: "0 9 * * 1-5",
        timezone: "Europe/Paris",
      };
      create(database, "command_weekdays", { schedule: weekdays });
      database.exec(
        "UPDATE routines SET next_fire_at = '2026-10-09T07:00:00.000Z'",
      );
      expect(claimFirst(database, "2026-10-09T07:00:00.000Z")).toMatchObject({
        scheduledAt: "2026-10-09T07:00:00.000Z",
      });
      expect(nextFireAt(database)).toBe("2026-10-12T07:00:00.000Z");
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
