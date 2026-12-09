import {
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_HTML_BYTES,
  MAX_SESSION_ITEM_TEXT_BYTES,
  MAX_SESSION_OPEN_ITEMS,
  type SessionStreamRecord,
  sessionStreamRecordSchema,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { SessionStreamState } from "./state.js";
import {
  appendSessionStreamRecords,
  listSessionStreamRecords,
} from "./storage.js";
import { makeStreamTestStore } from "./testing/fixture.js";
import { CHECK_LOG_OMITTED } from "./text.js";

const recordedAt = "2026-10-02T10:00:00.000Z";

const makeState = (lastSequence = 0) =>
  new SessionStreamState({
    epoch: "instance_test",
    lastSequence,
    now: () => recordedAt,
    sessionId: "session_test",
  });

const shape = (records: readonly SessionStreamRecord[]) =>
  records.map((record) => `${String(record.sequence)}:${record.type}`);

const message = (text: string) =>
  ({ kind: "message", role: "assistant", text }) as const;

/** Markup with what a text item loses: a terminal sequence, a zero-width space and a carriage return. */
const CONTROL_MARKUP = `<p>${String.fromCodePoint(27)}[2J${String.fromCodePoint(8203)}kept</p>\r\n`;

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

  it("keeps the approval an approval_request item names, open and decided", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    const item = {
      approvalId: "approval_01",
      kind: "approval_request",
      summary: "curl https://example.com",
    } as const;
    state.itemStarted({ item, key: "approval_01" });
    state.itemCompleted({
      item: { ...item, decision: "approved" },
      key: "approval_01",
      status: "completed",
    });
    expect(state.drain().slice(1)).toMatchObject([
      { item, type: "item.started" },
      { item: { ...item, decision: "approved" }, type: "item.completed" },
    ]);
  });

  it("orders started, coalesced deltas and completed records under one owner sequence", () => {
    const state = makeState(4);
    state.turnStarted("turn_01");
    state.itemStarted({ item: message(""), key: "msg" });
    state.itemDelta({ key: "msg", text: "Hel" });
    state.itemDelta({ key: "msg", text: "lo" });
    const live = state.drain();
    state.itemCompleted({
      item: message("Hello"),
      key: "msg",
      status: "completed",
    });
    state.turnCompleted("completed");
    const rest = state.drain();
    expect(shape(live)).toEqual([
      "5:turn.started",
      "6:item.started",
      "7:item.delta",
    ]);
    expect(live[2]).toMatchObject({ delta: "Hello", itemId: "item_6" });
    expect(shape(rest)).toEqual(["8:item.completed", "9:turn.completed"]);
    expect(
      [...live, ...rest].map((record) =>
        sessionStreamRecordSchema.parse(record),
      ),
    ).toEqual([...live, ...rest]);
    expect(shape(state.durable)).toEqual([
      "5:turn.started",
      "6:item.started",
      "8:item.completed",
      "9:turn.completed",
    ]);
  });

  it("keeps an html item's markup byte for byte, and records an error that names the bound for one outside its bounds", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    const html = CONTROL_MARKUP;
    const file = {
      byteLength: 9,
      digest: `sha256:${"a".repeat(64)}`,
      path: "index.html",
    };
    const refused = [
      { file: { ...file, path: "../index.html" }, kind: "html" },
      { html: "x".repeat(MAX_SESSION_ITEM_HTML_BYTES + 1), kind: "html" },
      {
        file: { ...file, byteLength: MAX_SESSION_HTML_FILE_BYTES + 1 },
        kind: "html",
      },
      { kind: "html" },
    ] as const;
    state.itemCompleted({
      item: { file, html, kind: "html" },
      key: "page",
      status: "completed",
    });
    refused.forEach((item, index) => {
      state.itemCompleted({
        item,
        key: `refused_${String(index)}`,
        status: "completed",
      });
    });
    const records = state.drain().slice(1);
    expect(records).toMatchObject([
      { item: { file, html, kind: "html" } },
      ...[
        "its file's path, digest or size is not valid",
        `its text is over ${String(MAX_SESSION_ITEM_HTML_BYTES)} bytes`,
        `its file is over ${String(MAX_SESSION_HTML_FILE_BYTES)} bytes`,
        "it has neither text nor a file",
      ].map((bound) => ({
        item: { kind: "error", message: `An HTML part was dropped: ${bound}.` },
      })),
    ]);
    expect(
      records.map((record) => sessionStreamRecordSchema.parse(record)),
    ).toEqual(records);
  });

  it("flushes pending deltas before any later record so their order holds", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({ item: message(""), key: "a" });
    state.itemDelta({ key: "a", text: "first" });
    state.itemStarted({
      item: { command: "ls", kind: "command" },
      key: "b",
    });
    expect(shape(state.drain())).toEqual([
      "1:turn.started",
      "2:item.started",
      "3:item.delta",
      "4:item.started",
    ]);
  });

  it("publishes each open item's text so a late viewer starts from it", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({ item: message(""), key: "msg" });
    state.itemDelta({ key: "msg", text: "partial" });
    expect(state.position()).toEqual({ openItems: [], sequence: 0 });
    state.drain();
    state.itemDelta({ key: "msg", text: " more" });
    expect(state.position()).toEqual({
      openItems: [
        {
          itemId: "item_2",
          kind: "message",
          sequence: 3,
          text: "partial",
          turnId: "turn_01",
        },
      ],
      sequence: 3,
    });
  });

  it("drops items reported outside a turn and closes what a turn leaves open", () => {
    const state = makeState();
    state.itemStarted({ item: message(""), key: "idle" });
    state.turnStarted("turn_01");
    state.itemStarted({ item: message(""), key: "msg" });
    state.itemDelta({ key: "msg", text: "cut off" });
    state.turnCompleted("interrupted");
    const records = state.drain();
    expect(shape(records)).toEqual([
      "1:turn.started",
      "2:item.started",
      "3:item.delta",
      "4:item.completed",
      "5:turn.completed",
    ]);
    expect(records[3]).toMatchObject({
      item: message("cut off"),
      status: "interrupted",
    });
  });

  it("closes the oldest open item when a Session holds too many", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    Array.from({ length: MAX_SESSION_OPEN_ITEMS + 1 }, (_, index) => {
      state.itemStarted({ item: message(""), key: `item${String(index)}` });
      return index;
    });
    const completed = state
      .drain()
      .filter((record) => record.type === "item.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      itemId: "item_2",
      status: "incomplete",
    });
  });

  it("bounds streamed text, marks it truncated and keeps it when completion omits it", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({
      item: { command: "cat big", kind: "command" },
      key: "c",
    });
    state.itemDelta({
      key: "c",
      text: "x".repeat(MAX_SESSION_ITEM_TEXT_BYTES),
    });
    state.itemDelta({ key: "c", text: "never" });
    state.itemCompleted({
      item: { command: "cat big", exitCode: 0, kind: "command" },
      key: "c",
      status: "completed",
    });
    const completed = state
      .drain()
      .find((record) => record.type === "item.completed");
    expect(completed).toMatchObject({
      item: { exitCode: 0, kind: "command", truncated: true },
    });
    expect(
      completed?.type === "item.completed" && completed.item.kind === "command"
        ? completed.item.output?.length
        : 0,
    ).toBe(16_384);
    expect(sessionStreamRecordSchema.safeParse(completed).success).toBe(true);
  });

  it("names an item completed without a start by its own sequence", () => {
    const state = makeState(10);
    state.turnStarted("turn_01");
    state.itemCompleted({
      item: message("done"),
      key: "late",
      status: "completed",
    });
    expect(state.drain()[1]).toMatchObject({
      itemId: "item_12",
      sequence: 12,
      type: "item.completed",
    });
  });

  it("closes an open turn when the runtime ends", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.close();
    state.close();
    expect(shape(state.drain())).toEqual([
      "1:turn.started",
      "2:turn.completed",
    ]);
  });

  it("keeps a turn open when the Node stops, with the text its items streamed, and marks where it resumes", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({ item: message(""), key: "msg" });
    state.itemDelta({ key: "msg", text: "chunk 1;" });
    state.suspend();
    state.suspend();
    const cut = state.drain();
    state.turnStarted("turn_01", "node_restart");
    state.turnCompleted("completed");
    const resumed = state.drain();
    expect(shape(cut)).toEqual([
      "1:turn.started",
      "2:item.started",
      "3:item.delta",
      "4:item.completed",
    ]);
    expect(cut[3]).toMatchObject({
      item: { text: "chunk 1;" },
      status: "interrupted",
    });
    expect(resumed).toMatchObject([
      { resumed: "node_restart", sequence: 5, type: "turn.started" },
      { sequence: 6, status: "completed", type: "turn.completed" },
    ]);
    expect(
      [...cut, ...resumed].map((record) =>
        sessionStreamRecordSchema.parse(record),
      ),
    ).toEqual([...cut, ...resumed]);
  });

  it("completes a terminal sequence split across deltas and strips invisible characters", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({ item: { command: "ls", kind: "command" }, key: "c" });
    state.itemDelta({ key: "c", text: `red ${String.fromCodePoint(27)}[3` });
    state.itemDelta({
      key: "c",
      text: `1mtext${String.fromCodePoint(8238)}${String.fromCodePoint(8203)}!`,
    });
    const deltas = state
      .drain()
      .flatMap((record) =>
        record.type === "item.delta" ? [record.delta] : [],
      );
    expect(deltas.join("")).toBe("red text!");
  });

  it("ignores a late completion of an item it closed for the open-item bound", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    Array.from({ length: MAX_SESSION_OPEN_ITEMS + 1 }, (_, index) => {
      state.itemStarted({ item: message(""), key: `item${String(index)}` });
      return index;
    });
    state.itemCompleted({
      item: message("late"),
      key: "item0",
      status: "completed",
    });
    state.itemDelta({ key: "item0", text: "late" });
    const completed = state
      .drain()
      .filter((record) => record.type === "item.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      itemId: "item_2",
      status: "incomplete",
    });
  });

  it("marks the published text truncated once the producer cuts it", () => {
    const state = makeState();
    state.turnStarted("turn_01");
    state.itemStarted({ item: { command: "yes", kind: "command" }, key: "c" });
    state.itemDelta({ key: "c", text: "y".repeat(20_000) });
    state.drain();
    expect(state.position().openItems[0]?.truncated).toBe(true);
  });
});
