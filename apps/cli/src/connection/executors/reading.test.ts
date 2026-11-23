import assert from "node:assert/strict";
import test from "node:test";

import type { ConnectionUsage } from "@maiaos/sdk";

import { describeReading, usageStateOf } from "./reading.js";

const DEADLINE_MS = 12_000;
const checkedAt = "2026-11-19T10:00:00.000Z";
const readAt = Date.parse(checkedAt);
const answered: ConnectionUsage = {
  checkedAt,
  windows: [{ id: "five_hour", kind: "session", usedPercent: 42 }],
};
const refused: ConnectionUsage = {
  checkedAt,
  unavailable: { message: "Signed out.", reason: "signed_out" },
  windows: [],
};

void test("a reading is live up to the 12 second fleet ask deadline and stale after it", () => {
  assert.equal(usageStateOf(answered, readAt), "live");
  assert.equal(usageStateOf(answered, readAt + DEADLINE_MS), "live");
  assert.equal(usageStateOf(answered, readAt + DEADLINE_MS + 1), "stale");
});

void test("an adapter that gave no reading is unknown, however recent", () => {
  assert.equal(usageStateOf(undefined, readAt), "unknown");
  assert.equal(usageStateOf(refused, readAt), "unknown");
  assert.equal(usageStateOf(refused, readAt + 3_600_000), "unknown");
});

void test("a time no one can read is stale, never live", () => {
  assert.equal(
    usageStateOf({ ...answered, checkedAt: "not a time, twenty ch" }, readAt),
    "stale",
  );
});

void test("a live reading prints its windows, a stale one says when it was read and no reading says why", () => {
  assert.equal(describeReading(answered, "live"), "5h 42%");
  assert.equal(
    describeReading(answered, "stale"),
    "5h 42% (stale, read 2026-11-19T10:00Z)",
  );
  assert.equal(describeReading(refused, "unknown"), "unknown: Signed out.");
  assert.equal(
    describeReading(
      { ...refused, unavailable: { reason: "unsupported" } },
      "unknown",
    ),
    "unknown: unsupported",
  );
  assert.equal(describeReading(undefined, "unknown"), "unknown");
});
