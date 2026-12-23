import assert from "node:assert/strict";
import test from "node:test";

import { localNodeStatusResultSchema } from "@maiaos/sdk";
import * as Duration from "effect/Duration";

import { NODE_STATUS } from "../../testing/node-status.js";

import { READING_DEADLINE, readingOf, unknownReading } from "./reading.js";

const DEADLINE_MS = 12_000;
const HOST = {
  diskFreePercent: 41,
  loadPerCpu: 0.37,
  memoryAvailablePercent: 62,
  observedAt: "2026-11-01T00:00:00.000Z",
};
const observedAt = Date.parse(HOST.observedAt);
const measured = localNodeStatusResultSchema.parse({
  ...NODE_STATUS,
  host: HOST,
  version: "0.1.0",
});

void test("a reading ages out after the 12 seconds the fleet gives a Node to answer", () => {
  assert.equal(Duration.toMillis(READING_DEADLINE), DEADLINE_MS);
});

const readingAt = (now: number) =>
  readingOf({ activeSessions: 2, now, status: measured });

void test("a reading is live up to the fleet ask deadline and stale after it", () => {
  const reading = {
    activeSessions: 2,
    diskFreePercent: 41,
    lifecycle: "ready",
    loadPerCpu: 0.37,
    memoryAvailablePercent: 62,
    observedAt: HOST.observedAt,
    version: "0.1.0",
  };
  assert.deepEqual(readingAt(observedAt + DEADLINE_MS), {
    ...reading,
    state: "live",
  });
  assert.deepEqual(readingAt(observedAt + DEADLINE_MS + 1), {
    ...reading,
    state: "stale",
  });
});

void test("a Node with no host reading is dated by its answer, and a time no one can read is stale", () => {
  const now = 1_000_000;
  const bare = readingOf({ now, status: NODE_STATUS });
  assert.deepEqual(bare, {
    lifecycle: "ready",
    observedAt: "1970-01-01T00:16:40.000Z",
    state: "live",
  });
  const garbled = localNodeStatusResultSchema.parse({
    ...NODE_STATUS,
    host: { ...HOST, observedAt: "not a time, twenty ch" },
  });
  assert.equal(readingOf({ now, status: garbled }).state, "stale");
});

void test("an unknown reading carries its reason and no measurement", () => {
  assert.deepEqual(unknownReading("no answer within 12s"), {
    reason: "no answer within 12s",
    state: "unknown",
  });
});
