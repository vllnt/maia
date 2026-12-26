import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  appendEvent,
  listAggregateEvents,
  pruneOldest,
} from "../../../../events/index.js";
import { readSessionRestartHandoff } from "../../../../session/storage/index.js";
import { appendNodeStarted } from "../../../../webhooks/index.js";
import { appendDerivedEvent } from "../../../journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../../schema/index.js";
import { inImmediateTransaction } from "../../../transaction/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 159;
const now = "2026-12-19T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const running = (database: DatabaseSync) =>
  database
    .prepare("SELECT session_id AS id FROM journal_running_sessions")
    .all();

/** Appends `events` to one Session's journal, in order. */
const sessionEvents = (
  database: DatabaseSync,
  sessionId: string,
  events: readonly (readonly [string, string])[],
) => {
  events.forEach(([kind, payloadJson], index) => {
    appendEvent(database, {
      aggregateId: sessionId,
      aggregateSequence: BigInt(index + 1),
      aggregateType: "session",
      kind,
      payloadJson,
      recordedAt: now,
      version: 1,
    });
  });
};

/** The Session's handoff as the activation reads it; every turn counts as a command. */
const handoffOf = (database: DatabaseSync, sessionId: string) =>
  readSessionRestartHandoff(
    database,
    { isDeclaredCommand: () => true, sessionId },
    () => ({ input: { text: "/compact", type: "text" }, sessionId }),
  );

const markOf = (database: DatabaseSync) =>
  database
    .prepare("SELECT running_through AS mark FROM event_journal_meta")
    .all();

describe(`migration ${String(VERSION)} the Node's running Sessions`, () => {
  it("starts with no running Session at mark 0 and keeps the journal's epoch", () => {
    using database = openAt(VERSION - 1);
    const { epoch } =
      database.prepare("SELECT epoch FROM event_journal_meta").get() ?? {};
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(running(database)).toEqual([]);
    expect(markOf(database)).toEqual([{ mark: 0 }]);
    expect(
      database.prepare("SELECT epoch FROM event_journal_meta").get()?.epoch,
    ).toBe(epoch);
  });

  it("applies once: a second run at the same version changes nothing", () => {
    using database = openAt(VERSION);
    database
      .prepare("INSERT INTO journal_running_sessions(session_id) VALUES (?)")
      .run("session_1");
    database.prepare("UPDATE event_journal_meta SET running_through = 7").run();
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(running(database)).toEqual([{ id: "session_1" }]);
    expect(markOf(database)).toEqual([{ mark: 7 }]);
  });

  it("holds each Session once, with an ID, at a mark that is never negative", () => {
    using database = openAt(VERSION);
    const add = (id: string) =>
      database
        .prepare("INSERT INTO journal_running_sessions(session_id) VALUES (?)")
        .run(id);
    add("session_1");
    expect(() => add("session_1")).toThrow(/UNIQUE|PRIMARY KEY/u);
    expect(() => add("")).toThrow(/CHECK/u);
    expect(() =>
      database
        .prepare("UPDATE event_journal_meta SET running_through = -1")
        .run(),
    ).toThrow(/CHECK/u);
  });

  it("keeps the handoff a Session certainly had pending at the upgrade, across a prune", () => {
    using database = openAt(VERSION - 1);
    const switched = JSON.stringify({
      from: { executor: "claude-code" },
      to: { executor: "codex-cli" },
    });
    sessionEvents(database, "session_1", [
      ["session.runtime.started", "{}"],
      ["session.executor.switched", switched],
    ]);
    sessionEvents(database, "session_cmd", [
      ["session.runtime.started", "{}"],
      ["turn.started", JSON.stringify({ turnId: "turn_cmd" })],
    ]);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT session_id AS id, before_revision AS revision, switched_json AS json FROM session_restart_handoffs",
        )
        .all(),
    ).toEqual([{ id: "session_1", json: switched, revision: 2 }]);
    // Command turns alone since its start: no row, so it reads the journal.
    expect(handoffOf(database, "session_cmd")).toMatchObject({
      beforeSessionRevision: "1",
    });
    sessionEvents(database, "session_later", [
      ["session.runtime.started", "{}"],
    ]);
    pruneOldest(database, {
      cutoffMs: Number.MAX_SAFE_INTEGER,
      limit: 4,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(handoffOf(database, "session_1")).toEqual({
      asOf: now,
      beforeSessionRevision: "2",
      switched: {
        from: { executor: "claude-code" },
        to: { executor: "codex-cli" },
      },
    });
  });
});

/** Before the cutoff of the first prune below. */
const pruned = "2026-11-01T10:00:00.000Z";

/** Appends a Node event as the v158 writer did, without a run-state row. */
const nodeEvent = (database: DatabaseSync, kind: string, payload: object) => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: "node",
      aggregateType: "node",
      kind,
      payloadJson: JSON.stringify(payload),
      recordedAt: pruned,
    });
  });
};

/** The Node's latest retained event, as type and payload. */
const lastNodeEvent = (database: DatabaseSync) =>
  listAggregateEvents(database, {
    afterAggregateSequence: "0",
    aggregateId: "node",
    aggregateType: "node",
    limit: 20,
  })
    .map((event) => [event.eventType, event.payloadJson])
    .at(-1);

describe(`migration ${String(VERSION)} the Node's run state`, () => {
  it.each([
    { previousShutdown: "unclean", run: "crashed", stopped: false },
    { previousShutdown: "clean", run: "stopped", stopped: true },
  ])(
    "reports a run that $run before the upgrade as $previousShutdown after the first prune deletes it",
    ({ previousShutdown, stopped }) => {
      const database = openAt(VERSION - 1);
      nodeEvent(database, "node.started", { previousShutdown: "clean" });
      if (stopped) nodeEvent(database, "node.stopping", { reason: "stop" });
      applyMigrations(database, VERSION, now);
      // A later event, so the first opt-in prune can delete the run's events.
      sessionEvents(database, "session_1", [["session.runtime.started", "{}"]]);
      pruneOldest(database, {
        cutoffMs: Date.parse(pruned) + 1,
        limit: stopped ? 2 : 1,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
      expect(lastNodeEvent(database)).toBeUndefined();
      appendNodeStarted(database, now);
      expect(lastNodeEvent(database)).toEqual([
        "node.started",
        JSON.stringify({ previousShutdown }),
      ]);
    },
  );
});
