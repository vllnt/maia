import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 142;
const now = "2026-12-05T10:00:00.000Z";
const later = "2026-12-05T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const targetedId = `routine_${"b".repeat(32)}`;
const triggerId = `trigger_${"c".repeat(32)}`;
const fireId = `fire_${"d".repeat(32)}`;
const precheck = JSON.stringify({
  command: ["/bin/sh", "precheck.sh"],
  digest: `sha256:${"e".repeat(64)}`,
  timeoutSeconds: 30,
});

/** A store at `version` with a Project and one executor routine that holds a precheck, a fire, a trigger and a call. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec(`
    INSERT INTO containers(container_id, name, revision, created_at, updated_at)
      VALUES ('container_1', 'Container', 1, '${now}', '${now}');
    INSERT INTO projects(project_id, name, container_id, revision, created_at, updated_at)
      VALUES ('project_1', 'Project', 'container_1', 1, '${now}', '${now}');
  `);
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, executor, prompt, state, next_fire_at, confirmed_by,
         revision, created_at, updated_at, precheck_json)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
         'Go.', 'active', ?, 'actor_1', 1, ?, ?, ?)`,
    )
    .run(routineId, later, now, now, precheck);
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
         reason, recorded_at, updated_at)
       VALUES (?, ?, ?, 'failed', 'home_session_unavailable', ?, ?)`,
    )
    .run(fireId, routineId, now, now, now);
  database
    .prepare(
      `INSERT INTO routine_triggers(trigger_id, routine_id, state, filters_json,
         rate_per_minute, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, 'active', '[]', 6, 'actor_1', 1, ?, ?)`,
    )
    .run(triggerId, routineId, now, now);
  return database;
};

/** A routine row with the route columns a test names; the rest is a cron routine of the Project. */
const insertRoute =
  (
    database: DatabaseSync,
    route: Readonly<Record<"agent" | "executor" | "mode" | "session", string>>,
  ) =>
  () =>
    database
      .prepare(
        `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
           project_id, agent_id, executor, mode, session_id, prompt, state,
           next_fire_at, confirmed_by, revision, created_at, updated_at)
         VALUES (?, 'Tick', '*/10 * * * *', 'UTC', 'project_1',
           NULLIF(?, ''), NULLIF(?, ''), ?, NULLIF(?, ''), 'Check in.',
           'active', ?, 'actor_1', 1, ?, ?)`,
      )
      .run(
        targetedId,
        route.agent,
        route.executor,
        route.mode,
        route.session,
        later,
        now,
        now,
      );

const NO_ROUTE = { agent: "", executor: "", mode: "new", session: "" };

describe(`migration ${String(VERSION)} routine target Session`, () => {
  it("keeps every routine, fire, trigger and precheck, each with no target Session", () => {
    const database = openAt(VERSION - 1);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT routine_id AS id, session_id AS session, precheck_json AS precheck FROM routines",
        )
        .all(),
    ).toEqual([
      { id: routineId, precheck, session: JSON.parse("null") as null },
    ]);
    expect(
      database.prepare("SELECT fire_id AS id, reason FROM routine_fires").all(),
    ).toEqual([{ id: fireId, reason: "home_session_unavailable" }]);
    expect(
      database.prepare("SELECT trigger_id AS id FROM routine_triggers").all(),
    ).toEqual([{ id: triggerId }]);
  });

  it("takes a continue routine that targets a Session with no Agent and no executor", () => {
    const database = openAt(VERSION);
    insertRoute(database, {
      ...NO_ROUTE,
      mode: "continue",
      session: "session_1",
    })();
    database
      .prepare(
        "UPDATE routines SET session_id = 'session_2' WHERE routine_id = ?",
      )
      .run(targetedId);
    expect(
      database
        .prepare(
          "SELECT session_id AS session FROM routines WHERE routine_id = ?",
        )
        .get(targetedId),
    ).toEqual({ session: "session_2" });
  });

  it("refuses a target on a new routine, a target with an executor, and a continue routine with neither Agent nor target", () => {
    const database = openAt(VERSION);
    expect(
      insertRoute(database, { ...NO_ROUTE, session: "session_1" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(
      insertRoute(database, {
        ...NO_ROUTE,
        executor: "codex-cli",
        mode: "continue",
        session: "session_1",
      }),
    ).toThrow(/CHECK constraint failed/u);
    expect(insertRoute(database, { ...NO_ROUTE, mode: "continue" })).toThrow(
      /CHECK constraint failed/u,
    );
  });

  it("keeps the definition immutable and fires as evidence", () => {
    const database = openAt(VERSION);
    expect(() =>
      database.prepare("UPDATE routines SET mode = 'continue'").run(),
    ).toThrow(/A routine definition is immutable/u);
    expect(() => database.prepare("DELETE FROM routine_fires").run()).toThrow(
      /Routine fires are evidence, never deleted/u,
    );
  });
});
