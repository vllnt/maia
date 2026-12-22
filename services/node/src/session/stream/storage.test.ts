import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { CHECK_LOG_OMITTED, SessionStreamState } from "./state/index.js";
import {
  appendSessionStreamRecords,
  listSessionStreamRecords,
  listSessionStreamTail,
  measureSessionStreamRange,
  readSessionStreamHead,
  readSessionStreamItemStarts,
  sessionStreamSessionExists,
  settleDanglingSessionStreams,
} from "./storage.js";
import {
  makeStreamTestStore,
  seedStreamSession,
  streamRecord,
} from "./testing/fixture.js";

const recordedAt = "2026-10-02T10:00:00.000Z";

const message = { kind: "message", role: "assistant", text: "Hi" } as const;

const history = [
  streamRecord(1, { turnId: "turn_01", type: "turn.started" }),
  streamRecord(2, {
    item: message,
    itemId: "item_2",
    turnId: "turn_01",
    type: "item.started",
  }),
  streamRecord(4, {
    item: message,
    itemId: "item_2",
    status: "completed",
    turnId: "turn_01",
    type: "item.completed",
  }),
  streamRecord(5, {
    status: "completed",
    turnId: "turn_01",
    type: "turn.completed",
  }),
  streamRecord(6, { turnId: "turn_02", type: "turn.started" }),
  streamRecord(7, {
    item: message,
    itemId: "item_7",
    turnId: "turn_02",
    type: "item.started",
  }),
];

const setup = () => {
  const { database } = makeStreamTestStore(["session_stream"]);
  appendSessionStreamRecords(database, history);
  return database;
};

describe("Session stream storage", () => {
  it("keeps durable records in owner order and refuses live-only deltas", () => {
    const database = setup();
    expect(
      appendSessionStreamRecords(database, [
        streamRecord(8, {
          delta: "x",
          itemId: "item_7",
          turnId: "turn_02",
          type: "item.delta",
        }),
      ]),
    ).toBe(0);
    expect(readSessionStreamHead(database, "session_stream")).toBe(7);
    expect(readSessionStreamHead(database, "session_other")).toBe(0);
    expect(
      listSessionStreamRecords(database, {
        afterSequence: 2,
        limit: 10,
        sessionId: "session_stream",
        throughSequence: 6,
      }).map((record) => record.sequence),
    ).toEqual([4, 5, 6]);
  });

  it("rolls back a whole batch when one record conflicts", () => {
    const database = setup();
    expect(() =>
      appendSessionStreamRecords(database, [
        streamRecord(8, { turnId: "turn_03", type: "turn.started" }),
        streamRecord(7, { turnId: "turn_03", type: "turn.started" }),
      ]),
    ).toThrow();
    expect(readSessionStreamHead(database, "session_stream")).toBe(7);
    expect(() =>
      database
        .prepare(
          "UPDATE session_stream_records SET turn_id = 'x' WHERE sequence = 1",
        )
        .run(),
    ).toThrow(/immutable/u);
  });

  it("measures a replay range and reads a bounded tail plus open item starts", () => {
    const database = setup();
    const range = {
      afterSequence: 0,
      sessionId: "session_stream",
      throughSequence: 7,
    };
    const measured = measureSessionStreamRange(database, range);
    expect(measured.records).toBe(6);
    expect(measured.bytes).toBeGreaterThan(0);
    expect(
      listSessionStreamTail(database, {
        limit: 3,
        maximumBytes: 1_000_000,
        sessionId: "session_stream",
        throughSequence: 7,
      }).map((record) => record.sequence),
    ).toEqual([5, 6, 7]);
    expect(
      listSessionStreamTail(database, {
        limit: 10,
        maximumBytes: 1,
        sessionId: "session_stream",
        throughSequence: 7,
      }),
    ).toEqual([]);
    expect(
      readSessionStreamItemStarts(database, "session_stream", [
        "item_2",
        "item_7",
      ]).map((record) => record.sequence),
    ).toEqual([2, 7]);
  });

  it("settles items and turns a crashed epoch left open, once", () => {
    const database = setup();
    expect(
      settleDanglingSessionStreams(database, {
        epoch: "instance_new",
        recordedAt: "2026-10-02T10:00:00.000Z",
      }),
    ).toEqual({ kept: [], records: 2 });
    const settled = listSessionStreamRecords(database, {
      afterSequence: 7,
      limit: 10,
      sessionId: "session_stream",
      throughSequence: 100,
    });
    expect(settled).toMatchObject([
      {
        epoch: "instance_new",
        itemId: "item_7",
        sequence: 8,
        status: "incomplete",
        type: "item.completed",
      },
      {
        sequence: 9,
        status: "interrupted",
        turnId: "turn_02",
        type: "turn.completed",
      },
    ]);
    expect(
      settleDanglingSessionStreams(database, {
        epoch: "instance_newer",
        recordedAt: "2026-10-02T10:00:00.000Z",
      }),
    ).toEqual({ kept: [], records: 0 });
  });

  it("keeps the turn a stop cut open while it may continue, and settles it once it may not", () => {
    const database = setup();
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state,
         input_text, resume_text, revision, session_revision, created_at, updated_at)
         VALUES ('turn_02', 'session_stream', 'command_02', 'queued', 'Go on.',
           'Continue.', 1, 1, ?, ?)`,
      )
      .run("2026-10-02T10:00:00.000Z", "2026-10-02T10:00:00.000Z");
    const settle = () =>
      settleDanglingSessionStreams(database, {
        epoch: "instance_new",
        recordedAt: "2026-10-02T10:00:00.000Z",
      });

    expect(settle()).toEqual({ kept: ["turn_02"], records: 1 });
    appendSessionStreamRecords(database, [
      streamRecord(9, {
        resumed: "node_restart",
        turnId: "turn_02",
        type: "turn.started",
      }),
    ]);
    expect(settle()).toEqual({ kept: ["turn_02"], records: 0 });
    database.exec("UPDATE session_turns SET resume_text = NULL");

    expect(settle()).toEqual({ kept: [], records: 1 });
    expect(
      listSessionStreamRecords(database, {
        afterSequence: 7,
        limit: 10,
        sessionId: "session_stream",
        throughSequence: 100,
      }).map(({ sequence, type }) => [sequence, type]),
    ).toEqual([
      [8, "item.completed"],
      [9, "turn.started"],
      [10, "turn.completed"],
    ]);
    expect(settle()).toEqual({ kept: [], records: 0 });
  });

  it("answers whether the attached Session exists", () => {
    const database = setup();
    seedStreamSession(database, "session_second");
    expect(sessionStreamSessionExists(database, "session_second")).toBe(true);
    expect(sessionStreamSessionExists(database, "session_missing")).toBe(false);
  });

  it("reports a row SQLite refuses as a non-retryable conflict", async () => {
    const { store } = makeStreamTestStore(["session_stream"]);
    await Effect.runPromise(store.appendSessionStreamRecords(history));
    const failure = await Effect.runPromise(
      Effect.flip(store.appendSessionStreamRecords(history.slice(0, 1))),
    );
    expect(failure).toMatchObject({
      code: "storage_conflict",
      retryable: false,
    });
  });
});

describe("Session stream state", () => {
  it("keeps no check log text in the stored, replayed or live records, whatever the harness names the tool", () => {
    const marker = "harmless-log-marker-7f3a";
    const state = new SessionStreamState({
      epoch: "instance_test",
      lastSequence: 0,
      now: () => recordedAt,
      sessionId: "session_stream",
    });
    state.turnStarted("turn_01");
    const names = ["maia.pr_checks_log_read", "mcp__maia__pr_checks_log_read"];
    names.forEach((name) => {
      state.itemStarted({ item: { kind: "tool_call", name }, key: name });
      state.itemDelta({ key: name, text: `error: ${marker}\n` });
    });
    const live = state.drain();
    names.forEach((name) => {
      state.itemCompleted({
        item: { kind: "tool_call", name, output: `error: ${marker}\n` },
        key: name,
        status: "completed",
      });
    });
    state.itemStarted({
      item: { kind: "tool_call", name: "maia.pr_status" },
      key: "status",
    });
    state.itemCompleted({
      item: { kind: "tool_call", name: "maia.pr_status", output: "open" },
      key: "status",
      status: "completed",
    });
    state.turnCompleted("completed");
    const { database } = makeStreamTestStore(["session_stream"]);
    appendSessionStreamRecords(database, state.durable);
    const replayed = listSessionStreamRecords(database, {
      afterSequence: 0,
      limit: 100,
      sessionId: "session_stream",
      throughSequence: 100,
    });
    [live, state.drain(), state.durable, replayed].forEach((records) => {
      expect(JSON.stringify(records)).not.toContain(marker);
    });
    const outputs = replayed.flatMap((record) =>
      record.type === "item.completed" && record.item.kind === "tool_call"
        ? [record.item.output]
        : [],
    );
    expect(outputs).toEqual([CHECK_LOG_OMITTED, CHECK_LOG_OMITTED, "open"]);
  });
});
