import assert from "node:assert/strict";
import test from "node:test";

import { listsEvidenceSamples } from "./lists.mjs";

/** @typedef {import("./runtime.mjs").Sample} Sample */

/**
 * The field `key` of the sample of `metric` for `subject`.
 * @param {ReadonlyArray<Sample>} samples
 * @param {Readonly<{ key: string; metric: string; subject: string }>} wanted
 * @returns {unknown}
 */
const fieldOf = (samples, { key, metric, subject }) =>
  Reflect.get(
    samples.find(
      (sample) => sample.metric === metric && sample.subject === subject,
    ) ?? {},
    key,
  );

/** @param {ReadonlyArray<Sample>} samples @param {string} metric @param {string} subject */
const valueOf = (samples, metric, subject) =>
  fieldOf(samples, { key: "value", metric, subject });

/** @param {ReadonlyArray<Sample>} samples @param {string} metric @param {string} subject */
const reasonOf = (samples, metric, subject) =>
  fieldOf(samples, { key: "reason", metric, subject });

const measured = listsEvidenceSamples(
  {
    cli: [{ bytes: 1162, command: "project list", p50Ms: 253 }],
    lists: {
      "chat desktop": {
        afterReadMs: 40,
        rows: 60,
        scroll: { dropped: 1, fps: 60 },
      },
    },
    reads: [{ bytes: 18_035, name: "project.list", p95Ms: 6 }],
  },
  "unused",
);

void test("turns each list of the evidence into web samples", () => {
  assert.equal(
    valueOf(measured, "lists.web.after_read.ms", "chat desktop"),
    40,
  );
  assert.equal(valueOf(measured, "lists.web.dom.rows", "chat desktop"), 60);
  assert.equal(valueOf(measured, "lists.web.scroll.fps", "chat desktop"), 60);
});

void test("turns each read and command of the evidence into samples", () => {
  assert.equal(valueOf(measured, "lists.node.read.p95.ms", "project.list"), 6);
  assert.equal(
    valueOf(measured, "lists.node.read.bytes", "project.list"),
    18_035,
  );
  assert.equal(valueOf(measured, "lists.cli.ms", "project list"), 253);
  assert.equal(valueOf(measured, "lists.cli.bytes", "project list"), 1162);
});

void test("names why a list, read or command has no value", () => {
  const samples = listsEvidenceSamples(
    {
      cli: [{ command: "inbox list", error: "Command failed" }],
      lists: { "chat phone": { failed: "failed: no target row" } },
      reads: [{ error: "fenced", name: "session.history.read" }],
    },
    "unused",
  );
  assert.equal(
    reasonOf(samples, "lists.web.first_row.ms", "chat phone"),
    "the list did not load: failed: no target row",
  );
  assert.equal(
    reasonOf(samples, "lists.node.read.p95.ms", "session.history.read"),
    "fenced",
  );
  assert.equal(
    reasonOf(samples, "lists.cli.ms", "inbox list"),
    "Command failed",
  );
});

void test("gives one unavailable sample when the benchmark wrote no evidence", () => {
  const samples = listsEvidenceSamples({}, "wrote no evidence: boom");
  assert.equal(samples.length, 1);
  assert.equal(
    Reflect.get(samples[0] ?? {}, "reason"),
    "wrote no evidence: boom",
  );
});
