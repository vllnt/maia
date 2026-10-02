import assert from "node:assert/strict";
import test from "node:test";

import {
  decodeSnapshot,
  isSampled,
  isUnavailable,
  measurementKey,
  snapshotSchemaVersion,
} from "./snapshot.mjs";

const snapshot = {
  createdAt: "2026-10-02T00:00:00.000Z",
  environment: {
    arch: "arm64",
    ci: false,
    cpuCount: 12,
    cpuModel: "Apple M2 Max",
    loadAverage: [1, 2, 3],
    memoryBytes: 34_359_738_368,
    node: "v24.19.0",
    platform: "darwin",
  },
  measurements: [
    { metric: "cli.standalone.bytes", value: 259_640 },
    { metric: "cli.start.help.ms", samples: [64, 66], value: 65 },
    {
      metric: "client.web.js.bytes",
      reason: "apps/client/dist is missing",
      status: "unavailable",
    },
    { metric: "tests.files", subject: "@maiaos/cli", value: 51 },
  ],
  schema: snapshotSchemaVersion,
  source: { dirty: false, revision: "a".repeat(40) },
  suites: ["size", "health", "startup"],
};

/** @param {Record<string, unknown>} changes */
const variant = (changes) => ({ ...snapshot, ...changes });

void test("decodes the maia.metrics/v1 shapes", () => {
  const decoded = decodeSnapshot(snapshot);
  assert.deepEqual(decoded, snapshot);
  const [exact, sampled, missing, subject] = decoded.measurements;
  assert.ok(exact && sampled && missing && subject);
  assert.equal(isSampled(sampled), true);
  assert.equal(isSampled(exact), false);
  assert.equal(isUnavailable(missing), true);
  assert.equal(measurementKey(subject), "tests.files[@maiaos/cli]");
  assert.equal(measurementKey(exact), "cli.standalone.bytes");
});

void test("rejects snapshots outside the schema", () => {
  /** @type {ReadonlyArray<readonly [string, Record<string, unknown>]>} */
  const invalid = [
    ["an excess field", { extra: true }],
    ["another schema", { schema: "maia.metrics/v2" }],
    ["a short revision", { source: { dirty: false, revision: "abc" } }],
    ["an unknown suite", { suites: ["speed"] }],
    [
      "a metric ID without a dot",
      { measurements: [{ metric: "x", value: 1 }] },
    ],
    [
      "no samples",
      { measurements: [{ metric: "a.b", samples: [], value: 1 }] },
    ],
    [
      "an infinite value",
      { measurements: [{ metric: "a.b", value: Number.POSITIVE_INFINITY }] },
    ],
    [
      "an unavailable metric without a reason",
      { measurements: [{ metric: "a.b", reason: "", status: "unavailable" }] },
    ],
  ];
  invalid.forEach(([name, changes]) => {
    assert.throws(() => decodeSnapshot(variant(changes)), Error, name);
  });
});

void test("rejects a measurement key that appears twice", () => {
  assert.throws(
    () =>
      decodeSnapshot(
        variant({
          measurements: [
            { metric: "tests.files", subject: "a", value: 1 },
            { metric: "tests.files", subject: "a", value: 2 },
          ],
        }),
      ),
    /measures tests\.files\[a\] twice/u,
  );
  assert.equal(
    decodeSnapshot(
      variant({
        measurements: [
          { metric: "tests.files", subject: "a", value: 1 },
          { metric: "tests.files", subject: "b", value: 2 },
        ],
      }),
    ).measurements.length,
    2,
  );
});
