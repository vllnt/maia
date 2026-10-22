import assert from "node:assert/strict";
import test from "node:test";

import {
  formatValue,
  renderComparisonMarkdown,
  renderComparisonTable,
  renderSnapshotTable,
  workflowAnnotations,
} from "./report.mjs";

/** @type {ReadonlyArray<import("./verdict.mjs").ComparisonRow>} */
const rows = [
  {
    base: 259_640,
    delta: 30_360,
    head: 290_000,
    key: "cli.standalone.bytes",
    metric: "cli.standalone.bytes",
    relative: 0.116_93,
    verdict: "fail",
  },
  {
    base: 60,
    delta: 10,
    head: 70,
    interval: { lower: 0.15, upper: 0.18 },
    key: "cli.start.help.ms",
    metric: "cli.start.help.ms",
    pValue: 0.0004,
    relative: 1 / 6,
    verdict: "warn",
  },
  {
    base: 51,
    delta: 0,
    head: 51,
    key: "tests.files[@maiaos/cli]",
    metric: "tests.files",
    relative: 0,
    subject: "@maiaos/cli",
    verdict: "unchanged",
  },
];

void test("formats values in their catalog unit", () => {
  assert.equal(formatValue(259_640, "cli.standalone.bytes"), "259,640 B");
  assert.equal(formatValue(64.581, "cli.start.help.ms"), "64.58 ms");
  assert.equal(formatValue(0.2896, "observation.idle_cpu.percent"), "0.29%");
  assert.equal(formatValue(51, "tests.files"), "51");
  assert.equal(formatValue(1.5, "retired.metric"), "1.50");
});

void test("renders a fixed-width table with changes, intervals and stars", () => {
  const lines = renderComparisonTable(rows).split("\n");
  assert.equal(lines.length, 4);
  assert.match(
    lines[0] ?? "",
    /^Metric\s+Base\s+Head\s+Change\s+Change %\s+95% CI\s+p\s+Verdict$/u,
  );
  assert.match(
    lines[1] ?? "",
    /cli\.standalone\.bytes\s+259,640 B\s+290,000 B\s+\+30,360 B\s+\+11\.69%.*fail$/u,
  );
  assert.match(
    lines[2] ?? "",
    /\[\+15\.00%, \+18\.00%\]\s+<0\.001 \*\*\*\s+warn$/u,
  );
  assert.match(lines[3] ?? "", /unchanged$/u);
});

void test("summarizes changed metrics in Markdown and counts the rest", () => {
  const markdown = renderComparisonMarkdown(rows, {
    base: "a".repeat(40),
    head: "b".repeat(40),
    mode: "stored",
  });
  assert.match(
    markdown,
    /^### Metrics: bbbbbbbbbbbb against aaaaaaaaaaaa \(stored\)/u,
  );
  assert.match(markdown, /\| cli\.standalone\.bytes \| 259,640 B \|/u);
  assert.doesNotMatch(markdown, /tests\.files/u);
  assert.match(markdown, /1 unchanged metric\(s\)/u);
  assert.match(
    renderComparisonMarkdown(
      [rows[2] ?? rows[0]].flatMap((row) => (row === undefined ? [] : [row])),
      {
        base: "a",
        head: "b",
        mode: "stored",
      },
    ),
    /Every metric is unchanged\./u,
  );
});

void test("annotates failures as errors and warnings as warnings", () => {
  const annotations = workflowAnnotations(rows);
  assert.equal(annotations.length, 2);
  assert.match(
    annotations[0] ?? "",
    /^::error title=Metrics fail::cli\.standalone\.bytes changed by \+30,360 B \(\+11\.69%25\); fix it or accept it with a "Metrics-Accepted: cli\.standalone\.bytes <reason>" commit trailer/u,
  );
  assert.match(annotations[1] ?? "", /^::warning title=Metrics warn::/u);
  assert.doesNotMatch(annotations.join(""), /\n/u);
  const fromZero = workflowAnnotations([
    { base: 0, delta: 3, head: 3, key: "x.y", metric: "x.y", verdict: "fail" },
  ]);
  assert.match(fromZero[0] ?? "", /x\.y changed by \+3; fix it/u);
});

void test("renders a snapshot with values, sample counts and owners", () => {
  const table = renderSnapshotTable({
    createdAt: "2026-10-02T00:00:00.000Z",
    environment: {
      arch: "arm64",
      ci: false,
      cpuCount: 1,
      cpuModel: "m",
      loadAverage: [],
      memoryBytes: 1,
      node: "v24.22.1",
      platform: "darwin",
    },
    measurements: [
      { metric: "cli.standalone.bytes", value: 259_640 },
      { metric: "cli.start.help.ms", samples: [64, 66], value: 65 },
      {
        metric: "client.web.js.bytes",
        reason: "not built",
        status: "unavailable",
      },
    ],
    schema: "maia.metrics/v1",
    source: { dirty: false, revision: "a".repeat(40) },
    suites: ["size"],
  });
  assert.match(table, /cli\.standalone\.bytes\s+259,640 B\s+apps\/cli/u);
  assert.match(table, /cli\.start\.help\.ms\s+65\.00 ms\s+2\s+apps\/cli/u);
  assert.match(table, /client\.web\.js\.bytes\s+unavailable: not built/u);
});
