import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { appendEvent } from "../../../../events/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-31T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const addSession = (database: DatabaseSync, sessionId: string): void => {
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
         runtime, profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_1', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(sessionId, now, now);
};

const addEvent = (
  database: DatabaseSync,
  event: { id: string; kind: string; revision: bigint; type: string },
): void => {
  appendEvent(database, {
    aggregateId: event.id,
    aggregateSequence: event.revision,
    aggregateType: event.type,
    kind: event.kind,
    payloadJson: "{}",
    recordedAt: now,
    version: 1,
  });
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES (?, ?, ?)
       ON CONFLICT(aggregate_type, aggregate_id)
       DO UPDATE SET revision = excluded.revision`,
    )
    .run(event.type, event.id, event.revision);
};

const column = (database: DatabaseSync, sql: string): unknown[] =>
  database
    .prepare(sql)
    .all()
    .map((row) => Object.values(row).map((value) => value ?? undefined));

describe("migration 73, state that read event rows", () => {
  it("gives each Session the revision of its latest stop event", () => {
    const database = openAt(72);
    ["s_stopped", "s_resumed", "s_never"].forEach((id) => {
      addSession(database, id);
    });
    const stop = (id: string, revision: bigint, kind: string) => {
      addEvent(database, { id, kind, revision, type: "session" });
    };
    stop("s_stopped", 2n, "session.stopped");
    stop("s_resumed", 2n, "session.stopped");
    stop("s_resumed", 3n, "session.resume.requested");
    stop("s_resumed", 4n, "session.stopped");
    stop("s_never", 2n, "session.resume.requested");
    applyMigrations(database, 73, now);
    expect(
      column(
        database,
        "SELECT session_id, stop_revision FROM sessions ORDER BY session_id",
      ),
    ).toEqual([
      ["s_never", undefined],
      ["s_resumed", 4],
      ["s_stopped", 2],
    ]);
  });

  it("gives each interrupt command the phase and revision of its latest event", () => {
    const database = openAt(72);
    const interrupt = (id: string, revision: bigint, phase: string) => {
      addEvent(database, {
        id,
        kind: `turn.interrupt.${phase}`,
        revision,
        type: "turn-interrupt",
      });
    };
    interrupt("c_open", 1n, "prepared");
    interrupt("c_done", 1n, "prepared");
    interrupt("c_done", 2n, "dispatching");
    interrupt("c_done", 3n, "settled");
    interrupt("c_dispatching", 1n, "prepared");
    interrupt("c_dispatching", 2n, "dispatching");
    interrupt("c_acknowledged", 1n, "prepared");
    interrupt("c_acknowledged", 2n, "dispatching");
    interrupt("c_acknowledged", 3n, "acknowledged");
    interrupt("c_unknown", 1n, "prepared");
    interrupt("c_unknown", 2n, "dispatching");
    interrupt("c_unknown", 3n, "outcome-unknown");
    applyMigrations(database, 73, now);
    expect(
      column(
        database,
        "SELECT command_id, phase, revision FROM turn_interrupts ORDER BY command_id",
      ),
    ).toEqual([
      ["c_acknowledged", "acknowledged", 3],
      ["c_dispatching", "dispatching", 2],
      ["c_done", "settled", 3],
      ["c_open", "prepared", 1],
      ["c_unknown", "outcome-unknown", 3],
    ]);
    applyMigrations(database, 73, now);
    expect(column(database, "SELECT count(*) FROM turn_interrupts")).toEqual([
      [5],
    ]);
  });

  it("leaves no row for an interrupt event of an unknown type", () => {
    const database = openAt(72);
    database
      .prepare(
        `INSERT INTO domain_events(event_id, source, ts_ms, aggregate_type,
           aggregate_id, aggregate_sequence, event_type, payload_json, recorded_at)
         VALUES ('event_' || hex(zeroblob(13)), 'node', 0, 'turn-interrupt',
           'c_odd', 1, 'turn.interrupt.unheard-of', '{}', ?)`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
         VALUES ('turn-interrupt', 'c_odd', 1)`,
      )
      .run();
    applyMigrations(database, 73, now);
    expect(column(database, "SELECT count(*) FROM turn_interrupts")).toEqual([
      [0],
    ]);
  });

  it("starts a new database empty and refuses a phase it does not know", () => {
    const database = openAt(73);
    expect(column(database, "SELECT count(*) FROM turn_interrupts")).toEqual([
      [0],
    ]);
    expect(() => {
      database.exec(
        "INSERT INTO turn_interrupts VALUES ('c', 'unknown-phase', 1)",
      );
    }).toThrow(/CHECK/u);
  });
});
