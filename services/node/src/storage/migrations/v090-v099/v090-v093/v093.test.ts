import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 93;
const now = "2026-11-21T10:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const triggerId = `trigger_${"b".repeat(32)}`;
const fireId = (letter: string) => `fire_${letter.repeat(32)}`;
const digest = "c".repeat(64);

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const withRoutine = (version: number): DatabaseSync => {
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
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, executor, prompt, state, next_fire_at, confirmed_by,
         revision, created_at, updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
         'Go.', 'active', ?, 'actor_1', 1, ?, ?)`,
    )
    .run(routineId, now, now, now);
  return database;
};

const insertFire = (
  database: DatabaseSync,
  fire: {
    readonly claimedAt?: string;
    readonly id: string;
    readonly kind: string;
    readonly outcome?: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         outcome, recorded_at, claimed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?)`,
    )
    .run(
      fire.id,
      routineId,
      fire.kind,
      fire.id,
      fire.outcome ?? "launching",
      now,
      fire.claimedAt ?? "",
      now,
    );

const insertTrigger = (database: DatabaseSync, overrides = {}) => {
  const values = {
    filters: "[]",
    id: triggerId,
    rate: 6,
    revision: 1,
    state: "active",
    ...overrides,
  };
  return database
    .prepare(
      `INSERT INTO routine_triggers(trigger_id, routine_id, state, filters_json,
         rate_per_minute, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'actor_1', ?, ?, ?)`,
    )
    .run(
      values.id,
      routineId,
      values.state,
      values.filters,
      values.rate,
      values.revision,
      now,
      now,
    );
};

const insertCall = (
  database: DatabaseSync,
  call: {
    readonly digest?: string;
    readonly fire?: string;
    readonly key?: string;
    readonly outcome?: string;
  } = {},
) =>
  database
    .prepare(
      `INSERT INTO routine_trigger_calls(trigger_id, signature_digest,
         idempotency_key, outcome, fire_id, received_at)
       VALUES (?, ?, NULLIF(?, ''), ?, NULLIF(?, ''), ?)`,
    )
    .run(
      triggerId,
      call.digest ?? digest,
      call.key ?? "",
      call.outcome ?? "filtered",
      call.fire ?? "",
      now,
    );

describe("migration 93", () => {
  it("rebuilds the fires and keeps every earlier row, claim and index", () => {
    const before = withRoutine(VERSION - 1);
    insertFire(before, { id: fireId("1"), kind: "cron" });
    insertFire(before, { id: fireId("2"), kind: "manual" });
    insertFire(before, { claimedAt: now, id: fireId("3"), kind: "manual" });
    const rows = () =>
      before
        .prepare(
          "SELECT fire_id, trigger_kind, outcome, claimed_at FROM routine_fires ORDER BY sequence",
        )
        .all();
    const earlier = rows();
    applyMigrations(before, VERSION, now);
    expect(rows()).toEqual(earlier);
    const indexes = before
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'routine_fires'",
      )
      .all()
      .map((index) => String(index.name));
    expect(indexes).toEqual(
      expect.arrayContaining([
        "routine_fires_slot",
        "routine_fires_recent",
        "routine_fires_session",
        "routine_fires_unclaimed",
      ]),
    );
  });

  it("admits a webhook fire that waits unclaimed, and never a claimed cron fire", () => {
    const database = withRoutine(VERSION);
    expect(() =>
      insertFire(database, { id: fireId("4"), kind: "webhook" }),
    ).not.toThrow();
    expect(() =>
      insertFire(database, { id: fireId("5"), kind: "queue" }),
    ).toThrow(/CHECK/u);
    expect(() =>
      insertFire(database, { claimedAt: now, id: fireId("6"), kind: "cron" }),
    ).toThrow(/CHECK/u);
    expect(
      database
        .prepare(
          `SELECT fire_id AS fireId FROM routine_fires
           WHERE trigger_kind <> 'cron' AND claimed_at IS NULL`,
        )
        .all(),
    ).toEqual([{ fireId: fireId("4") }]);
  });

  it("keeps the fire evidence rules: claimed once, identity fixed, never deleted", () => {
    const database = withRoutine(VERSION);
    insertFire(database, { id: fireId("7"), kind: "webhook" });
    const claim = () =>
      database
        .prepare("UPDATE routine_fires SET claimed_at = ? WHERE fire_id = ?")
        .run(now, fireId("7"));
    expect(claim).not.toThrow();
    expect(claim).toThrow(/claimed once/u);
    expect(() =>
      database
        .prepare("DELETE FROM routine_fires WHERE fire_id = ?")
        .run(fireId("7")),
    ).toThrow(/never deleted/u);
    expect(() =>
      database
        .prepare(
          "UPDATE routine_fires SET trigger_kind = 'manual' WHERE fire_id = ?",
        )
        .run(fireId("7")),
    ).toThrow(/immutable/u);
  });

  it("stores a trigger's limits and never a signing secret", () => {
    const database = withRoutine(VERSION);
    expect(() => insertTrigger(database)).not.toThrow();
    expect(() =>
      insertTrigger(database, { id: `trigger_${"d".repeat(32)}`, rate: 0 }),
    ).toThrow(/CHECK/u);
    expect(() =>
      insertTrigger(database, { id: `trigger_${"d".repeat(32)}`, rate: 61 }),
    ).toThrow(/CHECK/u);
    expect(() =>
      insertTrigger(database, {
        filters: "x".repeat(4097),
        id: `trigger_${"d".repeat(32)}`,
      }),
    ).toThrow(/CHECK/u);
    expect(() => insertTrigger(database, { id: "trigger_short" })).toThrow(
      /CHECK/u,
    );
    const columns = database
      .prepare("SELECT name FROM pragma_table_info('routine_triggers')")
      .all()
      .map((column) => String(column.name));
    expect(columns.some((name) => /secret|signing|key/u.test(name))).toBe(
      false,
    );
  });

  it("freezes a trigger's definition, keeps a disabled one disabled and never deletes", () => {
    const database = withRoutine(VERSION);
    insertTrigger(database);
    const change = (set: string) => () =>
      database
        .prepare(`UPDATE routine_triggers SET ${set} WHERE trigger_id = ?`)
        .run(triggerId);
    expect(change("rate_per_minute = 7")).toThrow(/immutable/u);
    expect(change("filters_json = '[]'")).toThrow(/immutable/u);
    expect(change("routine_id = routine_id")).toThrow(/immutable/u);
    expect(
      change(`state = 'disabled', revision = 2, updated_at = '${now}'`),
    ).not.toThrow();
    expect(change("state = 'active'")).toThrow(/stays disabled/u);
    expect(() =>
      database
        .prepare("DELETE FROM routine_triggers WHERE trigger_id = ?")
        .run(triggerId),
    ).toThrow(/never deleted/u);
  });

  it("refuses a repeated signature or a repeated key and ties a fire to its call", () => {
    const database = withRoutine(VERSION);
    insertTrigger(database);
    insertFire(database, { id: fireId("8"), kind: "webhook" });
    expect(() =>
      insertCall(database, {
        fire: fireId("8"),
        key: "event-1",
        outcome: "fired",
      }),
    ).not.toThrow();
    // The same signature again is a replay.
    expect(() =>
      insertCall(database, { key: "event-2", outcome: "filtered" }),
    ).toThrow(/UNIQUE/u);
    // A fresh signature with a repeated key is a duplicate.
    expect(() =>
      insertCall(database, {
        digest: "e".repeat(64),
        key: "event-1",
        outcome: "filtered",
      }),
    ).toThrow(/UNIQUE/u);
    // Calls without a key never collide on the key.
    expect(() =>
      insertCall(database, { digest: "e".repeat(64) }),
    ).not.toThrow();
    expect(() =>
      insertCall(database, { digest: "f".repeat(64) }),
    ).not.toThrow();
    // A fired call names its fire, and a filtered one names none.
    expect(() =>
      insertCall(database, { digest: "1".repeat(64), outcome: "fired" }),
    ).toThrow(/CHECK/u);
    expect(() =>
      insertCall(database, {
        digest: "2".repeat(64),
        fire: fireId("8"),
        outcome: "filtered",
      }),
    ).toThrow(/CHECK/u);
    expect(() => insertCall(database, { digest: "short" })).toThrow(/CHECK/u);
  });
});
