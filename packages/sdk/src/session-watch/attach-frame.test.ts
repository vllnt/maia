import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Metric } from "effect";

import {
  sessionAttachFrameReader,
  skippedSessionItems,
} from "./attach-frame.js";

const frame = (body: Record<string, unknown>) => ({
  correlationId: "request_1",
  operationId: "session.attach",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  streamId: "stream_one",
  terminal: false,
  ...body,
});

const record = (sequence: number, body: Record<string, unknown>) => ({
  epoch: "epoch_one",
  recordedAt: "2026-11-26T10:00:00.000Z",
  schemaVersion: "maia.session-stream/v1",
  sequence,
  sessionId: "session_one",
  turnId: "turn_one",
  ...body,
});

const message = { kind: "message", role: "assistant", text: "known" };
/** An item of a kind a newer Node could add, with fields this SDK has no schema for. */
const hologram = { depth: 3, kind: "hologram", shape: "…" };

const completed = (sequence: number, item: Record<string, unknown>) =>
  record(sequence, {
    item,
    itemId: `item_${String(sequence)}`,
    status: "completed",
    type: "item.completed",
  });

const started = (sequence: number, item: Record<string, unknown>) =>
  record(sequence, {
    item,
    itemId: `item_${String(sequence)}`,
    type: "item.started",
  });

const openItem = (sequence: number, kind: string) => ({
  itemId: `item_${String(sequence)}`,
  kind,
  sequence,
  text: "",
  turnId: "turn_one",
});

const skipped = (): number =>
  Effect.runSync(Metric.value(skippedSessionItems)).count;

/** What `read` added to the count of skipped items. */
const counting = <TValue>(read: () => TValue) => {
  const before = skipped();
  const value = read();
  return { skipped: skipped() - before, value };
};

void test("skips the records that start or complete an item of an unknown kind, and counts each", () => {
  const read = counting(() =>
    sessionAttachFrameReader.parse(
      frame({
        data: {
          records: [
            record(1, { type: "turn.started" }),
            started(2, hologram),
            completed(3, hologram),
            completed(4, message),
          ],
        },
        kind: "records",
      }),
    ),
  );
  assert.equal(read.value.kind, "records");
  assert.deepEqual(
    read.value.kind === "records" &&
      read.value.data.records.map(({ sequence }) => sequence),
    [1, 4],
  );
  assert.equal(read.skipped, 2);
});

void test("skips an open item of an unknown kind, and counts it", () => {
  const read = counting(() =>
    sessionAttachFrameReader.parse(
      frame({
        data: {
          openItems: [openItem(2, "hologram"), openItem(3, "message")],
          sequence: 3,
        },
        kind: "synchronized",
      }),
    ),
  );
  assert.deepEqual(
    read.value.kind === "synchronized" &&
      read.value.data.openItems.map(({ kind }) => kind),
    ["message"],
  );
  assert.equal(read.skipped, 1);
});

void test("reads a batch that holds unknown items alone as a heartbeat at its last record", () => {
  const read = counting(() =>
    sessionAttachFrameReader.parse(
      frame({
        data: { records: [started(7, hologram), completed(8, hologram)] },
        kind: "records",
      }),
    ),
  );
  assert.equal(read.value.kind, "heartbeat");
  assert.deepEqual(read.value.data, { sequence: 8 });
  assert.equal(read.skipped, 2);
});

void test("reads a frame of known items as the registry's schema does, and counts nothing", () => {
  const known = frame({
    data: { records: [completed(1, message)] },
    kind: "records",
  });
  const read = counting(() => sessionAttachFrameReader.safeParse(known));
  assert.deepEqual(read.value, { data: known, success: true });
  assert.equal(read.skipped, 0);
});

void test("still refuses a known item that is invalid, a kind that is not text and a frame it cannot read, and counts nothing", () => {
  const refused = [
    frame({
      data: { records: [completed(1, { kind: "message", role: "nobody" })] },
      kind: "records",
    }),
    frame({ data: { records: [completed(1, { kind: 7 })] }, kind: "records" }),
    frame({
      data: { records: [completed(1, hologram), { type: "turn.started" }] },
      kind: "records",
    }),
    frame({ data: { records: [] }, kind: "records" }),
    "not a frame",
  ];
  const read = counting(() =>
    refused.map((input) => sessionAttachFrameReader.safeParse(input).success),
  );
  assert.deepEqual(
    read.value,
    refused.map(() => false),
  );
  assert.equal(read.skipped, 0);
});
