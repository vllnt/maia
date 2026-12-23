import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 94;
const now = "2026-11-22T10:00:00.000Z";
const later = "2026-11-22T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const otherRoutineId = `routine_${"d".repeat(32)}`;
const agentId = `agent_${"e".repeat(32)}`;
const eventId = `event_${"a".repeat(26)}`;
const otherEventId = `event_${"b".repeat(26)}`;
const triggerId = `trigger_${"c".repeat(32)}`;
const kind = "session.status.changed";
const constraint = /CHECK constraint failed/u;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const withProject = (version: number): DatabaseSync => {
  const database = openAt(version);
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_1', 'Container', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, container_id, revision, created_at, updated_at)
       VALUES ('project_1', 'Project', 'container_1', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, 'project_1', ?)",
    )
    .run(agentId, now);
  return database;
};

/** An empty string stands for an absent text column and -1 for an absent cursor; `NULLIF` stores each as NULL. */
type RoutineValues = {
  readonly agentId: string;
  readonly cursor: number;
  readonly executor: string;
  readonly expression: string;
  readonly kind: string;
  readonly nextFireAt: string;
  readonly routineId: string;
  readonly state: string;
  readonly timeZone: string;
};

const cronRoutine: RoutineValues = {
  agentId: "",
  cursor: -1,
  executor: "codex-cli",
  expression: "*/15 * * * *",
  kind: "",
  nextFireAt: later,
  routineId,
  state: "active",
  timeZone: "UTC",
};

const eventRoutine: RoutineValues = {
  ...cronRoutine,
  cursor: 7,
  expression: "",
  kind,
  nextFireAt: "",
  timeZone: "",
};

/** A routine as this migration's schema stores it. */
const insertRoutine = (
  database: DatabaseSync,
  base: RoutineValues,
  overrides: Partial<RoutineValues> = {},
) => {
  const values = { ...base, ...overrides };
  return database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         event_kind, event_cursor, project_id, agent_id, executor, prompt, state,
         next_fire_at, confirmed_by, revision, created_at, updated_at)
       VALUES (?, 'Triage', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''),
         NULLIF(?, -1), 'project_1', NULLIF(?, ''), NULLIF(?, ''), 'Go.', ?,
         NULLIF(?, ''), 'actor_1', 1, ?, ?)`,
    )
    .run(
      values.routineId,
      values.expression,
      values.timeZone,
      values.kind,
      values.cursor,
      values.agentId,
      values.executor,
      values.state,
      values.nextFireAt,
      now,
      now,
    );
};

/** A routine as the schema before this migration stores it, which has no event columns. */
const insertLegacyRoutine = (
  database: DatabaseSync,
  values: Partial<
    Pick<RoutineValues, "agentId" | "executor" | "routineId" | "state">
  > = {},
) => {
  const {
    agentId: agent,
    executor,
    routineId: id,
    state,
  } = {
    ...cronRoutine,
    ...values,
  };
  return database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, agent_id, executor, prompt, state, next_fire_at,
         confirmed_by, revision, created_at, updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', NULLIF(?, ''),
         NULLIF(?, ''), 'Go.', ?, CASE ? WHEN 'active' THEN ? END, 'actor_1', 1,
         ?, ?)`,
    )
    .run(id, agent, executor, state, state, later, now, now);
};

type FireValues = {
  readonly eventId?: string;
  readonly fireId: string;
  readonly missed?: number;
  readonly outcome: string;
  readonly reason?: string;
  readonly routineId?: string;
  readonly scheduledAt?: string;
  readonly sessionId?: string;
  readonly trigger?: "cron" | "event" | "manual" | "webhook";
};

/**
 * A fire as this migration's schema stores it. An empty string and a zero stand
 * for an absent column, which `NULLIF` stores as NULL; a manual or webhook fire
 * that has not launched is the one kind of fire left unclaimed.
 */
const insertFire = (database: DatabaseSync, fire: FireValues) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         missed, event_id, outcome, reason, session_id, turn_id, recorded_at,
         claimed_at, updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, 0), NULLIF(?, ''), ?, NULLIF(?, ''),
         NULLIF(?, ''), NULLIF(?, ''), ?,
         CASE WHEN ? IN ('manual', 'webhook') AND ? <> 'launching' THEN ? END,
         ?)`,
    )
    .run(
      fire.fireId,
      fire.routineId ?? routineId,
      fire.trigger ?? "cron",
      fire.scheduledAt ?? now,
      fire.missed ?? 0,
      fire.eventId ?? "",
      fire.outcome,
      fire.reason ?? "",
      fire.sessionId ?? "",
      fire.sessionId === undefined ? "" : "turn_1",
      now,
      fire.trigger ?? "cron",
      fire.outcome,
      later,
      now,
    );

/** A fire as the schema before this migration stores it, which has no event trigger or event column and takes a webhook. */
const insertLegacyFire = (
  database: DatabaseSync,
  fire: {
    readonly fireId: string;
    readonly outcome: string;
    readonly reason?: string;
    readonly routineId?: string;
    readonly scheduledAt?: string;
    readonly sessionId?: string;
    readonly trigger?: "cron" | "manual" | "webhook";
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         outcome, reason, session_id, turn_id, recorded_at, claimed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?,
         CASE WHEN ? IN ('manual', 'webhook') AND ? <> 'launching' THEN ? END,
         ?)`,
    )
    .run(
      fire.fireId,
      fire.routineId ?? routineId,
      fire.trigger ?? "cron",
      fire.scheduledAt ?? now,
      fire.outcome,
      fire.reason ?? "",
      fire.sessionId ?? "",
      fire.sessionId === undefined ? "" : "turn_1",
      now,
      fire.trigger ?? "cron",
      fire.outcome,
      later,
      now,
    );

const routineColumns = `sequence, routine_id, name, cron_expression, time_zone,
  project_id, agent_id, connection_id, executor, mode, model, prompt, state,
  next_fire_at, confirmed_by, revision, created_at, updated_at`;

const triggerColumns = `sequence, trigger_id, routine_id, state, filters_json,
  rate_per_minute, confirmed_by, revision, created_at, updated_at`;

const callColumns = `sequence, trigger_id, signature_digest, idempotency_key,
  outcome, fire_id, received_at`;

const fireColumns = `sequence, fire_id, routine_id, trigger_kind, scheduled_at,
  missed, outcome, reason, session_id, turn_id, recorded_at, claimed_at,
  updated_at`;

/** A definition with its whitespace collapsed, so a comparison reads its words, not its layout. */
const collapsed = (sql: unknown): string =>
  String(sql).replaceAll(/\s+/gu, " ");

const triggerSql = (database: DatabaseSync, name: string): string =>
  collapsed(
    database
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
      )
      .all(name)
      .flatMap((row) => Object.values(row))
      .join(""),
  );

/**
 * Every row, index, trigger and sequence the rebuild must put back, in the
 * columns both schemas share. Each index and trigger comes back with its
 * definition, except the two tables and the two triggers that now guard the
 * event columns and the index of unclaimed fires, which a test pins itself,
 * and the new event index.
 */
const snapshot = (database: DatabaseSync) => ({
  calls: database
    .prepare(
      `SELECT ${callColumns} FROM routine_trigger_calls ORDER BY sequence`,
    )
    .all(),
  fires: database
    .prepare(`SELECT ${fireColumns} FROM routine_fires ORDER BY sequence`)
    .all(),
  objects: database
    .prepare(
      `SELECT type, name, tbl_name,
         CASE WHEN name IN ('routines', 'routine_fires',
             'routines_definition_immutable', 'routine_fires_identity_immutable',
             'routine_fires_unclaimed')
           THEN '' ELSE sql END AS sql
       FROM sqlite_master
       WHERE tbl_name IN ('routines', 'routine_fires', 'routine_triggers',
           'routine_trigger_calls') AND sql IS NOT NULL
         AND name <> 'routine_fires_event'
       ORDER BY type, name`,
    )
    .all()
    .map((row) => ({ ...row, sql: collapsed(row.sql) })),
  routines: database
    .prepare(`SELECT ${routineColumns} FROM routines ORDER BY sequence`)
    .all(),
  sequences: database
    .prepare(
      `SELECT name, seq FROM sqlite_sequence
       WHERE name IN ('routines', 'routine_fires', 'routine_triggers',
         'routine_trigger_calls') ORDER BY name`,
    )
    .all(),
  triggers: database
    .prepare(`SELECT ${triggerColumns} FROM routine_triggers ORDER BY sequence`)
    .all(),
});

/** A signed trigger and its two calls, one that fired the first webhook fire and one a filter dropped. */
const insertLegacyTrigger = (database: DatabaseSync) => {
  database
    .prepare(
      `INSERT INTO routine_triggers(trigger_id, routine_id, state, filters_json,
         rate_per_minute, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, 'active', '{}', 10, 'actor_1', 1, ?, ?)`,
    )
    .run(triggerId, routineId, now, now);
  const call = database.prepare(
    `INSERT INTO routine_trigger_calls(trigger_id, signature_digest,
       idempotency_key, outcome, fire_id, received_at)
     VALUES (?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), ?)`,
  );
  call.run(
    triggerId,
    "a".repeat(64),
    "key-1",
    "fired",
    `fire_${"7".repeat(32)}`,
    now,
  );
  call.run(triggerId, "b".repeat(64), "", "filtered", "", later);
};

const seedHistory = (database: DatabaseSync) => {
  insertLegacyRoutine(database);
  insertLegacyRoutine(database, {
    agentId,
    executor: "",
    routineId: otherRoutineId,
    state: "paused",
  });
  insertLegacyFire(database, {
    fireId: `fire_${"1".repeat(32)}`,
    outcome: "started",
    sessionId: "session_1",
  });
  insertLegacyFire(database, {
    fireId: `fire_${"2".repeat(32)}`,
    outcome: "failed",
    reason: "held",
    scheduledAt: later,
  });
  insertLegacyFire(database, {
    fireId: `fire_${"3".repeat(32)}`,
    outcome: "launching",
    trigger: "manual",
  });
  insertLegacyFire(database, {
    fireId: `fire_${"4".repeat(32)}`,
    outcome: "failed",
    reason: "agent_disabled",
    routineId: otherRoutineId,
  });
  insertLegacyFire(database, {
    fireId: `fire_${"5".repeat(32)}`,
    outcome: "started",
    sessionId: "session_2",
    trigger: "manual",
  });
  insertLegacyFire(database, {
    fireId: `fire_${"7".repeat(32)}`,
    outcome: "launching",
    trigger: "webhook",
  });
  insertLegacyFire(database, {
    fireId: `fire_${"8".repeat(32)}`,
    outcome: "started",
    sessionId: "session_3",
    trigger: "webhook",
  });
  insertLegacyTrigger(database);
};

/** What a routine's schedule columns hold, with an empty string and -1 for an absent column. */
const schedules = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT routine_id AS id, COALESCE(cron_expression, '') AS expression,
         COALESCE(event_kind, '') AS kind, COALESCE(event_cursor, -1) AS cursor,
         COALESCE(next_fire_at, '') AS next
       FROM routines ORDER BY sequence`,
    )
    .all();

describe(`migration ${String(VERSION)}: a routine fires on an event`, () => {
  it("keeps every routine, fire, index, trigger and sequence, and gives each the cron schedule it had", () => {
    const database = withProject(VERSION - 1);
    seedHistory(database);
    const before = snapshot(database);
    expect(before.fires).toHaveLength(7);
    expect(before.triggers).toHaveLength(1);
    expect(before.calls).toHaveLength(2);
    const routineGuard = triggerSql(database, "routines_definition_immutable");
    const fireGuard = triggerSql(database, "routine_fires_identity_immutable");
    expect(routineGuard).not.toContain("event_kind");
    expect(fireGuard).not.toContain("event_id");

    applyMigrations(database, VERSION, now);

    expect(snapshot(database)).toEqual(before);
    expect(triggerSql(database, "routines_definition_immutable")).toBe(
      routineGuard.replace("time_zone, ", "time_zone, event_kind, "),
    );
    expect(triggerSql(database, "routine_fires_identity_immutable")).toBe(
      fireGuard.replace("missed, ", "missed, event_id, "),
    );
    expect(
      database
        .prepare(
          `SELECT COUNT(*) AS events FROM routines
           WHERE event_kind IS NOT NULL OR event_cursor IS NOT NULL`,
        )
        .get(),
    ).toEqual({ events: 0 });
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS events FROM routine_fires WHERE event_id IS NOT NULL",
        )
        .get(),
    ).toEqual({ events: 0 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE '%held%' OR name LIKE '%_v94'",
        )
        .all(),
    ).toEqual([]);
    insertFire(database, {
      fireId: `fire_${"6".repeat(32)}`,
      outcome: "launching",
      scheduledAt: "2026-11-22T11:00:00.000Z",
    });
    expect(
      database
        .prepare("SELECT MAX(sequence) AS latest FROM routine_fires")
        .get(),
    ).toEqual({ latest: 8 });
  });

  it("stores a cron routine, an active event routine with a cursor, and a paused one of either kind", () => {
    const database = withProject(VERSION);
    insertRoutine(database, cronRoutine);
    insertRoutine(database, eventRoutine, { routineId: otherRoutineId });
    insertRoutine(database, eventRoutine, {
      routineId: `routine_${"b".repeat(32)}`,
      state: "paused",
    });
    insertRoutine(database, cronRoutine, {
      nextFireAt: "",
      routineId: `routine_${"c".repeat(32)}`,
      state: "paused",
    });
    expect(schedules(database)).toEqual([
      {
        cursor: -1,
        expression: "*/15 * * * *",
        id: routineId,
        kind: "",
        next: later,
      },
      { cursor: 7, expression: "", id: otherRoutineId, kind, next: "" },
      {
        cursor: 7,
        expression: "",
        id: `routine_${"b".repeat(32)}`,
        kind,
        next: "",
      },
      {
        cursor: -1,
        expression: "*/15 * * * *",
        id: `routine_${"c".repeat(32)}`,
        kind: "",
        next: "",
      },
    ]);
  });

  it.each([
    [
      "both a cron expression and an event kind",
      { cursor: 0, expression: "*/15 * * * *", timeZone: "UTC" },
    ],
    [
      "neither a cron expression nor an event kind",
      { cursor: -1, kind: "", state: "paused" },
    ],
    [
      "a cron expression without a time zone",
      { cursor: -1, kind: "", timeZone: "" },
    ],
    ["an event kind without a cursor", { cursor: -1 }],
    [
      "a cursor on a cron routine",
      {
        cursor: 3,
        expression: "*/15 * * * *",
        kind: "",
        nextFireAt: later,
        timeZone: "UTC",
      },
    ],
    ["a next fire time on an active event routine", { nextFireAt: later }],
    ["a negative cursor", { cursor: -2 }],
    ["an event kind over 128 characters", { kind: "k".repeat(129) }],
  ] satisfies readonly (readonly [string, Partial<RoutineValues>])[])(
    "refuses a routine with %s",
    (_, overrides) => {
      const database = withProject(VERSION);
      expect(() => insertRoutine(database, eventRoutine, overrides)).toThrow(
        constraint,
      );
    },
  );

  it("refuses an active cron routine without a next fire time", () => {
    const database = withProject(VERSION);
    expect(() =>
      insertRoutine(database, cronRoutine, { nextFireAt: "" }),
    ).toThrow(constraint);
  });

  it("moves the cursor of an event routine and keeps its kind and schedule immutable", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    database
      .prepare("UPDATE routines SET event_cursor = 99 WHERE routine_id = ?")
      .run(routineId);
    database
      .prepare("UPDATE routines SET state = 'paused' WHERE routine_id = ?")
      .run(routineId);
    expect(
      database
        .prepare("SELECT event_cursor AS cursor, state FROM routines")
        .all(),
    ).toEqual([{ cursor: 99, state: "paused" }]);
    expect(() => {
      database
        .prepare(
          "UPDATE routines SET event_kind = 'session.activity.changed' WHERE routine_id = ?",
        )
        .run(routineId);
    }).toThrow(/definition is immutable/u);
    expect(() => {
      database
        .prepare(
          "UPDATE routines SET cron_expression = '0 * * * *' WHERE routine_id = ?",
        )
        .run(routineId);
    }).toThrow(/definition is immutable/u);
  });

  it("records an event fire with the event it consumed, the earlier events it folded in, and a skip as overlap", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    insertFire(database, {
      eventId,
      fireId: `fire_${"1".repeat(32)}`,
      missed: 2,
      outcome: "launching",
      trigger: "event",
    });
    insertFire(database, {
      eventId: otherEventId,
      fireId: `fire_${"2".repeat(32)}`,
      outcome: "skipped",
      reason: "overlap",
      scheduledAt: later,
      trigger: "event",
    });
    expect(
      database
        .prepare(
          `SELECT trigger_kind AS trigger, event_id AS eventId,
             COALESCE(missed, 0) AS missed, outcome
           FROM routine_fires ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      { eventId, missed: 2, outcome: "launching", trigger: "event" },
      {
        eventId: otherEventId,
        missed: 0,
        outcome: "skipped",
        trigger: "event",
      },
    ]);
  });

  it("fires one event once per routine, but the same event for each routine", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    insertRoutine(database, eventRoutine, { routineId: otherRoutineId });
    insertFire(database, {
      eventId,
      fireId: `fire_${"1".repeat(32)}`,
      outcome: "launching",
      trigger: "event",
    });
    expect(() =>
      insertFire(database, {
        eventId,
        fireId: `fire_${"2".repeat(32)}`,
        outcome: "launching",
        scheduledAt: later,
        trigger: "event",
      }),
    ).toThrow(/UNIQUE constraint failed/u);
    insertFire(database, {
      eventId,
      fireId: `fire_${"3".repeat(32)}`,
      outcome: "launching",
      routineId: otherRoutineId,
      trigger: "event",
    });
    expect(
      database.prepare("SELECT COUNT(*) AS fires FROM routine_fires").get(),
    ).toEqual({ fires: 2 });
  });

  it.each([
    ["an event fire without an event", { trigger: "event" }],
    ["a cron fire with an event", { eventId, trigger: "cron" }],
    ["a manual fire with an event", { eventId, trigger: "manual" }],
    ["a webhook fire with an event", { eventId, trigger: "webhook" }],
    [
      "an event whose ID is the wrong length",
      { eventId: "event_short", trigger: "event" },
    ],
    [
      "an event whose ID is not an event ID",
      { eventId: `fire_${"a".repeat(27)}`, trigger: "event" },
    ],
    ["a manual fire that folded events in", { missed: 1, trigger: "manual" }],
    ["a webhook fire that folded events in", { missed: 1, trigger: "webhook" }],
  ] satisfies readonly (readonly [string, Partial<FireValues>])[])(
    "refuses %s",
    (_, fire) => {
      const database = withProject(VERSION);
      insertRoutine(database, eventRoutine);
      expect(() =>
        insertFire(database, {
          fireId: `fire_${"9".repeat(32)}`,
          outcome: "launching",
          ...fire,
        }),
      ).toThrow(constraint);
    },
  );

  it("leaves a manual and a webhook fire waiting unclaimed, and never an event fire", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    insertFire(database, {
      fireId: `fire_${"1".repeat(32)}`,
      outcome: "launching",
      trigger: "manual",
    });
    insertFire(database, {
      fireId: `fire_${"2".repeat(32)}`,
      outcome: "launching",
      scheduledAt: later,
      trigger: "webhook",
    });
    expect(
      database
        .prepare(
          `SELECT fire_id AS id FROM routine_fires
           WHERE trigger_kind IN ('manual', 'webhook') AND claimed_at IS NULL
           ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      { id: `fire_${"1".repeat(32)}` },
      { id: `fire_${"2".repeat(32)}` },
    ]);
    insertFire(database, {
      eventId,
      fireId: `fire_${"3".repeat(32)}`,
      outcome: "launching",
      trigger: "event",
    });
    expect(() => {
      database
        .prepare("UPDATE routine_fires SET claimed_at = ? WHERE fire_id = ?")
        .run(later, `fire_${"3".repeat(32)}`);
    }).toThrow(constraint);
  });

  it("refuses a trigger that is not cron, event, manual or webhook", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    expect(() =>
      database
        .prepare(
          `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind,
             scheduled_at, outcome, recorded_at, updated_at)
           VALUES (?, ?, 'push', ?, 'launching', ?, ?)`,
        )
        .run(`fire_${"9".repeat(32)}`, routineId, now, now, now),
    ).toThrow(constraint);
  });

  it("keeps the event of a fire immutable and every settled fire final", () => {
    const database = withProject(VERSION);
    insertRoutine(database, eventRoutine);
    insertFire(database, {
      eventId,
      fireId: `fire_${"1".repeat(32)}`,
      outcome: "launching",
      trigger: "event",
    });
    expect(() => {
      database
        .prepare("UPDATE routine_fires SET event_id = ? WHERE routine_id = ?")
        .run(otherEventId, routineId);
    }).toThrow(/identity is immutable/u);
    database
      .prepare(
        "UPDATE routine_fires SET outcome = 'failed', reason = 'launch_failed'",
      )
      .run();
    expect(() => {
      database.prepare("UPDATE routine_fires SET reason = 'held'").run();
    }).toThrow(/settled routine fire is final/u);
  });
});
