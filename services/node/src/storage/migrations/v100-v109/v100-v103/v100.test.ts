import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 100;
const now = "2026-11-24T10:00:00.000Z";
const later = "2026-11-24T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const eventRoutineId = `routine_${"b".repeat(32)}`;
const pausedRoutineId = `routine_${"d".repeat(32)}`;
const triggerId = `trigger_${"c".repeat(32)}`;
const eventId = `event_${"a".repeat(26)}`;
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
  return database;
};

/** What a routine's schedule columns hold; an empty string, -1 and 0 stand for an absent column, which `NULLIF` stores as NULL. */
type RoutineValues = {
  readonly cursor: number;
  readonly expression: string;
  readonly intervalMinutes: number;
  readonly intervalStart: string;
  readonly kind: string;
  readonly nextFireAt: string;
  readonly onceAt: string;
  readonly routineId: string;
  readonly state: string;
  readonly timeZone: string;
};

const cronRoutine: RoutineValues = {
  cursor: -1,
  expression: "*/15 * * * *",
  intervalMinutes: 0,
  intervalStart: "",
  kind: "",
  nextFireAt: later,
  onceAt: "",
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
  routineId: eventRoutineId,
  timeZone: "",
};

const onceRoutine: RoutineValues = {
  ...cronRoutine,
  expression: "",
  onceAt: later,
  timeZone: "",
};

const intervalRoutine: RoutineValues = {
  ...cronRoutine,
  expression: "",
  intervalMinutes: 90,
  intervalStart: now,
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
         event_kind, event_cursor, once_at, interval_minutes, interval_start,
         project_id, executor, prompt, state, next_fire_at, confirmed_by,
         revision, created_at, updated_at)
       VALUES (?, 'Triage', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''),
         NULLIF(?, -1), NULLIF(?, ''), NULLIF(?, 0), NULLIF(?, ''), 'project_1',
         'codex-cli', 'Go.', ?, NULLIF(?, ''), 'actor_1', 1, ?, ?)`,
    )
    .run(
      values.routineId,
      values.expression,
      values.timeZone,
      values.kind,
      values.cursor,
      values.onceAt,
      values.intervalMinutes,
      values.intervalStart,
      values.state,
      values.nextFireAt,
      now,
      now,
    );
};

/** A routine as the schema before this migration stores it, which has no once or interval columns. */
const insertLegacyRoutine = (database: DatabaseSync, values: RoutineValues) =>
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         event_kind, event_cursor, project_id, executor, prompt, state,
         next_fire_at, confirmed_by, revision, created_at, updated_at)
       VALUES (?, 'Triage', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''),
         NULLIF(?, -1), 'project_1', 'codex-cli', 'Go.', ?, NULLIF(?, ''),
         'actor_1', 1, ?, ?)`,
    )
    .run(
      values.routineId,
      values.expression,
      values.timeZone,
      values.kind,
      values.cursor,
      values.state,
      values.nextFireAt,
      now,
      now,
    );

/** A fire as the schema before this migration stores it; an empty string and a zero stand for an absent column. */
const insertFire = (
  database: DatabaseSync,
  fire: {
    readonly eventId?: string;
    readonly fireId: string;
    readonly outcome: string;
    readonly reason?: string;
    readonly routineId?: string;
    readonly scheduledAt?: string;
    readonly sessionId?: string;
    readonly trigger?: "cron" | "event" | "manual" | "webhook";
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         event_id, outcome, reason, session_id, turn_id, recorded_at, claimed_at,
         updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), NULLIF(?, ''),
         NULLIF(?, ''), ?,
         CASE WHEN ? IN ('manual', 'webhook') AND ? <> 'launching' THEN ? END,
         ?)`,
    )
    .run(
      fire.fireId,
      fire.routineId ?? routineId,
      fire.trigger ?? "cron",
      fire.scheduledAt ?? now,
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

const routineColumns = `sequence, routine_id, name, cron_expression, time_zone,
  event_kind, event_cursor, project_id, agent_id, connection_id, executor, mode,
  model, prompt, state, next_fire_at, confirmed_by, revision, created_at,
  updated_at`;

const fireColumns = `sequence, fire_id, routine_id, trigger_kind, scheduled_at,
  missed, event_id, outcome, reason, session_id, turn_id, recorded_at,
  claimed_at, updated_at`;

const triggerColumns = `sequence, trigger_id, routine_id, state, filters_json,
  rate_per_minute, confirmed_by, revision, created_at, updated_at`;

const callColumns = `sequence, trigger_id, signature_digest, idempotency_key,
  outcome, fire_id, received_at`;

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
 * Every row, index, trigger and sequence the rebuild must put back. Each index
 * and trigger comes back with its definition, except the table and the
 * trigger that now guard the new columns, which a test pins itself.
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
         CASE WHEN name IN ('routines', 'routines_definition_immutable')
           THEN '' ELSE sql END AS sql
       FROM sqlite_master
       WHERE tbl_name IN ('routines', 'routine_fires', 'routine_triggers',
           'routine_trigger_calls') AND sql IS NOT NULL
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
const insertTrigger = (database: DatabaseSync) => {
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
  insertLegacyRoutine(database, cronRoutine);
  insertLegacyRoutine(database, eventRoutine);
  insertLegacyRoutine(database, {
    ...cronRoutine,
    nextFireAt: "",
    routineId: pausedRoutineId,
    state: "paused",
  });
  insertFire(database, {
    fireId: `fire_${"1".repeat(32)}`,
    outcome: "started",
    sessionId: "session_1",
  });
  insertFire(database, {
    fireId: `fire_${"2".repeat(32)}`,
    outcome: "failed",
    reason: "held",
    scheduledAt: later,
  });
  insertFire(database, {
    fireId: `fire_${"3".repeat(32)}`,
    outcome: "launching",
    trigger: "manual",
  });
  insertFire(database, {
    eventId,
    fireId: `fire_${"4".repeat(32)}`,
    outcome: "started",
    routineId: eventRoutineId,
    sessionId: "session_2",
    trigger: "event",
  });
  insertFire(database, {
    fireId: `fire_${"7".repeat(32)}`,
    outcome: "launching",
    trigger: "webhook",
  });
  insertTrigger(database);
};

describe(`migration ${String(VERSION)}: a routine fires once or every fixed interval`, () => {
  it("keeps every routine, fire, index, trigger and sequence, and gives each the schedule it had", () => {
    const database = withProject(VERSION - 1);
    seedHistory(database);
    const before = snapshot(database);
    expect(before.routines).toHaveLength(3);
    expect(before.fires).toHaveLength(5);
    expect(before.triggers).toHaveLength(1);
    expect(before.calls).toHaveLength(2);
    const guard = triggerSql(database, "routines_definition_immutable");
    expect(guard).not.toContain("once_at");

    applyMigrations(database, VERSION, now);

    expect(snapshot(database)).toEqual(before);
    expect(triggerSql(database, "routines_definition_immutable")).toBe(
      guard.replace(
        "event_kind, ",
        "event_kind, once_at, interval_minutes, interval_start, ",
      ),
    );
    expect(
      database
        .prepare(
          `SELECT COUNT(*) AS timed FROM routines
           WHERE once_at IS NOT NULL OR interval_minutes IS NOT NULL
             OR interval_start IS NOT NULL`,
        )
        .get(),
    ).toEqual({ timed: 0 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE '%held%' OR name LIKE '%_v100'",
        )
        .all(),
    ).toEqual([]);
  });

  it("stores a once routine and an interval routine beside the cron and event ones", () => {
    const database = withProject(VERSION);
    insertRoutine(database, cronRoutine);
    insertRoutine(database, eventRoutine);
    insertRoutine(database, onceRoutine, { routineId: pausedRoutineId });
    insertRoutine(database, intervalRoutine, {
      routineId: `routine_${"e".repeat(32)}`,
    });
    expect(
      database
        .prepare(
          `SELECT COALESCE(once_at, '') AS onceAt,
             COALESCE(interval_minutes, 0) AS minutes,
             COALESCE(interval_start, '') AS start
           FROM routines ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      { minutes: 0, onceAt: "", start: "" },
      { minutes: 0, onceAt: "", start: "" },
      { minutes: 0, onceAt: later, start: "" },
      { minutes: 90, onceAt: "", start: now },
    ]);
  });

  it("keeps a disabled once routine, the state a once routine takes after its fire", () => {
    const database = withProject(VERSION);
    insertRoutine(database, onceRoutine, { nextFireAt: "", state: "disabled" });
    expect(
      database
        .prepare(
          "SELECT state, COALESCE(next_fire_at, '') AS next FROM routines",
        )
        .get(),
    ).toEqual({ next: "", state: "disabled" });
  });

  it.each([
    {
      name: "a routine with no schedule",
      values: {
        ...cronRoutine,
        expression: "",
        timeZone: "",
      },
    },
    {
      name: "a cron routine that also has an instant",
      values: { ...cronRoutine, onceAt: later },
    },
    {
      name: "a cron routine that also has an interval",
      values: { ...cronRoutine, intervalMinutes: 60, intervalStart: now },
    },
    {
      name: "an event routine that also has an instant",
      values: { ...eventRoutine, onceAt: later },
    },
    {
      name: "a once routine that also has an interval",
      values: { ...onceRoutine, intervalMinutes: 60, intervalStart: now },
    },
    {
      name: "an interval with no start",
      values: { ...intervalRoutine, intervalStart: "" },
    },
    {
      name: "a start with no interval",
      values: { ...onceRoutine, intervalStart: now, onceAt: "" },
    },
    {
      name: "an interval below one minute",
      values: { ...intervalRoutine, intervalMinutes: -5 },
    },
    {
      name: "an interval above 366 days",
      values: { ...intervalRoutine, intervalMinutes: 527_041 },
    },
    {
      name: "an instant that is not a canonical instant",
      values: { ...onceRoutine, onceAt: "2026-11-24T10:15:00Z" },
    },
    {
      name: "an active once routine with no next fire",
      values: { ...onceRoutine, nextFireAt: "" },
    },
    {
      name: "a disabled once routine with a next fire",
      values: { ...onceRoutine, state: "disabled" },
    },
  ])("refuses $name", ({ values }) => {
    const database = withProject(VERSION);
    expect(() => insertRoutine(database, values)).toThrow(constraint);
  });

  it("refuses to change the instant, step or start of a stored routine", () => {
    const database = withProject(VERSION);
    insertRoutine(database, onceRoutine);
    insertRoutine(database, intervalRoutine, {
      routineId: pausedRoutineId,
    });
    expect(() => {
      database.exec(
        "UPDATE routines SET once_at = '2027-01-01T00:00:00.000Z' WHERE once_at IS NOT NULL",
      );
    }).toThrow(/definition is immutable/u);
    expect(() => {
      database.exec(
        "UPDATE routines SET interval_minutes = 60 WHERE interval_minutes IS NOT NULL",
      );
    }).toThrow(/definition is immutable/u);
    expect(() => {
      database.exec(
        "UPDATE routines SET interval_start = '2027-01-01T00:00:00.000Z' WHERE interval_start IS NOT NULL",
      );
    }).toThrow(/definition is immutable/u);
  });
});
