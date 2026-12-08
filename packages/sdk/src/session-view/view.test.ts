import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  SESSION_STREAM_SCHEMA_VERSION,
  type SessionAttachFrame,
  sessionAttachFrameSchema,
  type SessionStreamRecord,
} from "@maiaos/protocol";

import {
  initialSessionAttachView,
  MAX_SESSION_VIEW_TURN_ITEMS,
  MAX_SESSION_VIEW_TURNS,
  reduceSessionAttach,
  sessionAttachCursor,
  type SessionAttachView,
} from "./view.js";

const EPOCH = "instance_one";
const message = (text: string) =>
  ({ kind: "message", role: "assistant", text }) as const;

type Body = Pick<SessionAttachFrame, "data" | "kind" | "terminal">;

const frame = (body: Body): SessionAttachFrame =>
  sessionAttachFrameSchema.parse({
    correlationId: "attach_view",
    ...body,
    operationId: "session.attach",
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
    streamId: "stream_view",
  });

const fields = (sequence: number, turnId = "turn_01") =>
  ({
    epoch: EPOCH,
    recordedAt: "2026-10-02T10:00:00.000Z",
    schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
    sequence,
    sessionId: "session_view",
    turnId,
  }) as const;

const attached = (mode: "replay" | "snapshot", epoch = EPOCH) =>
  frame({
    data: { epoch, mode, sessionId: "session_view" },
    kind: "attached",
    terminal: false,
  });
const records = (...values: readonly SessionStreamRecord[]) =>
  frame({ data: { records: values }, kind: "records", terminal: false });

const reduce = (
  frames: readonly SessionAttachFrame[],
  view = initialSessionAttachView,
) => frames.reduce<SessionAttachView>(reduceSessionAttach, view);

const turn = [
  { ...fields(1), type: "turn.started" },
  { ...fields(2), item: message(""), itemId: "item_2", type: "item.started" },
  { ...fields(3), delta: "Hel", itemId: "item_2", type: "item.delta" },
  { ...fields(4), delta: "lo", itemId: "item_2", type: "item.delta" },
] as const satisfies readonly SessionStreamRecord[];

const page = (digit: string, html: string) =>
  ({
    file: {
      byteLength: html.length,
      digest: `sha256:${digit.repeat(64)}`,
      path: "reports/index.html",
    },
    html,
    kind: "html",
  }) as const;

void test("keeps each version of an HTML page as its own item, whole and with no streamed text", () => {
  const versions = [page("a", "<p>one</p>"), page("b", "<p>two</p>")];
  const view = reduce([
    attached("snapshot"),
    records(
      { ...fields(1), type: "turn.started" },
      ...versions.map((item, index) => ({
        ...fields(index + 2),
        item,
        itemId: `item_${String(index + 2)}`,
        status: "completed" as const,
        type: "item.completed" as const,
      })),
    ),
  ]);
  assert.deepEqual(
    view.turns[0]?.items,
    versions.map((item, index) => ({
      item,
      itemId: `item_${String(index + 2)}`,
      sequence: index + 2,
      status: "completed",
      text: "",
      truncated: false,
    })),
  );
});

void test("projects records once, in owner order, across a repeated replay", () => {
  const view = reduce([
    attached("snapshot"),
    records(...turn),
    frame({
      data: { openItems: [], sequence: 4 },
      kind: "synchronized",
      terminal: false,
    }),
    records(turn[2], turn[3]),
  ]);
  assert.equal(view.synchronized, true);
  assert.deepEqual(sessionAttachCursor(view), { epoch: EPOCH, sequence: 4 });
  assert.deepEqual(view.turns, [
    {
      items: [
        {
          item: message(""),
          itemId: "item_2",
          sequence: 4,
          status: "open",
          text: "Hello",
          truncated: false,
        },
      ],
      status: "running",
      turnId: "turn_01",
    },
  ]);
});

void test("starts a late viewer from the open item's text, then appends live deltas", () => {
  const view = reduce([
    attached("snapshot"),
    records(turn[0], turn[1]),
    frame({
      data: {
        openItems: [
          {
            itemId: "item_2",
            kind: "message",
            sequence: 4,
            text: "Hello",
            turnId: "turn_01",
          },
        ],
        sequence: 4,
      },
      kind: "synchronized",
      terminal: false,
    }),
    records({
      ...fields(5),
      delta: " there",
      itemId: "item_2",
      type: "item.delta",
    }),
    records({
      ...fields(6),
      item: message("Hello there"),
      itemId: "item_2",
      status: "completed",
      type: "item.completed",
    }),
    records({ ...fields(7), status: "completed", type: "turn.completed" }),
  ]);
  assert.equal(view.turns[0]?.items[0]?.text, "Hello there");
  assert.equal(view.turns[0]?.items[0]?.status, "completed");
  assert.equal(view.turns[0]?.status, "completed");
});

void test("keeps why a failed turn failed", () => {
  const failure = {
    code: "connection_failed",
    message: "Codex could not reach the model provider.",
  };
  const view = reduce([
    attached("snapshot"),
    records({ ...fields(1), type: "turn.started" }),
    records({
      ...fields(2),
      failure,
      status: "failed",
      type: "turn.completed",
    }),
  ]);
  assert.equal(view.turns[0]?.status, "failed");
  assert.deepEqual(view.turns[0]?.failure, failure);
});

void test("restarts on a snapshot or a new epoch and keeps state on a same-epoch replay", () => {
  const before = reduce([attached("snapshot"), records(...turn)]);
  assert.equal(reduce([attached("replay")], before).turns.length, 1);
  assert.equal(reduce([attached("snapshot")], before).turns.length, 0);
  const restarted = reduce([attached("replay", "instance_two")], before);
  assert.deepEqual(restarted.turns, []);
  assert.equal(restarted.sequence, 0);
  assert.equal(restarted.epoch, "instance_two");
});

void test("ends with an explicit resync or error, and a reattach clears it", () => {
  const resync = reduce([
    attached("snapshot"),
    frame({
      data: { reason: "backpressure", recovery: "reattach-after-cursor" },
      kind: "resync",
      terminal: true,
    }),
  ]);
  assert.deepEqual(resync.end, { kind: "resync", reason: "backpressure" });
  assert.equal(reduce([attached("replay")], resync).end, undefined);
  const failed = reduce([
    frame({
      data: {
        error: {
          code: "resource_not_found",
          message: "Missing.",
          retryable: false,
        },
      },
      kind: "error",
      terminal: true,
    }),
  ]);
  assert.deepEqual(failed.end, {
    code: "resource_not_found",
    kind: "error",
    message: "Missing.",
  });
});

void test("ignores a delta for an item it never saw and bounds the turns it keeps", () => {
  const orphan = reduce([
    attached("snapshot"),
    records({ ...fields(9), delta: "x", itemId: "item_1", type: "item.delta" }),
  ]);
  assert.deepEqual(orphan.turns, [
    { items: [], status: "running", turnId: "turn_01" },
  ]);
  const started = Array.from(
    { length: MAX_SESSION_VIEW_TURNS + 1 },
    (_, index) => ({
      ...fields(index + 1, `turn_${String(index)}`),
      type: "turn.started" as const,
    }),
  );
  const many = reduce([
    attached("snapshot"),
    records(...started.slice(0, 32)),
    records(...started.slice(32)),
  ]);
  assert.equal(many.turns.length, MAX_SESSION_VIEW_TURNS);
  assert.equal(many.turns[0]?.turnId, "turn_1");
});

void test("keeps the newest items of a long turn", () => {
  const items = Array.from(
    { length: MAX_SESSION_VIEW_TURN_ITEMS + 2 },
    (_, index) => ({
      ...fields(index + 1),
      item: message(String(index)),
      itemId: `item_${String(index + 1)}`,
      status: "completed" as const,
      type: "item.completed" as const,
    }),
  );
  const view = Array.from({ length: Math.ceil(items.length / 64) }, (_, page) =>
    records(...items.slice(page * 64, page * 64 + 64)),
  ).reduce<SessionAttachView>(
    reduceSessionAttach,
    reduce([attached("snapshot")]),
  );
  assert.equal(view.turns[0]?.items.length, MAX_SESSION_VIEW_TURN_ITEMS);
  assert.equal(view.turns[0]?.items[0]?.itemId, "item_3");
});
