import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  decodeKpiResult,
  environmentOf,
  judge,
  KPI_SCHEMA,
  seriesOf,
  writeKpiResult,
} from "./kpi-result.mjs";

/** @returns {import("./kpi-result.mjs").KpiResult} */
const result = () => ({
  budgets: [],
  busyHost: false,
  command: "node scripts/benchmarks/measure.mjs start-and-send --runs 3",
  commit: "0123456789abcdef0123456789abcdef01234567",
  environment: environmentOf([1.5]),
  executor: "codex-cli (stand-in agent)",
  kpi: "start-and-send",
  measuredAt: "2026-12-15T02:30:12.345Z",
  notes: [],
  runs: 3,
  schema: KPI_SCHEMA,
  series: [seriesOf("first-answer", "ms", [30, 10, 20])],
  story: "start-and-send",
  warmup: 1,
});

void test("a series keeps its raw samples and takes nearest-rank percentiles", () => {
  const series = seriesOf("first-answer", "ms", [30, 10, 20, 40]);
  assert.deepEqual(series.samples, [30, 10, 20, 40]);
  assert.equal(series.p50, 20);
  assert.equal(series.p95, 40);
  assert.throws(
    () => decodeKpiResult({ ...result(), series: [seriesOf("x", "ms", [])] }),
    /start-and-send: /u,
  );
});

void test("a series within its story budget passes and one over it fails", () => {
  const series = [seriesOf("first-answer", "ms", [500, 800])];
  const rule = /** @type {const} */ ({
    budget: "wallSeconds",
    series: "first-answer",
    statistic: "p95",
    story: "start-and-send",
    toUnit: 1000,
  });
  assert.deepEqual(judge(series, { wallSeconds: 90 }, rule), {
    limit: 90_000,
    name: "wallSeconds",
    series: "first-answer",
    statistic: "p95",
    story: "start-and-send",
    value: 800,
    within: true,
  });
  assert.equal(judge(series, { wallSeconds: 0.5 }, rule)?.within, false);
  assert.equal(judge(series, {}, rule), undefined);
  assert.equal(judge([], { wallSeconds: 90 }, rule), undefined);
});

void test("the environment names the machine without its name", () => {
  const environment = environmentOf([2]);
  assert.ok(environment.cores > 0);
  assert.ok(environment.memoryBytes > 0);
  assert.deepEqual(Object.keys(environment).toSorted(), [
    "cores",
    "cpu",
    "kernel",
    "load1",
    "memoryBytes",
    "node",
    "os",
  ]);
});

void test("a result decodes, and one missing a field or adding one fails naming the KPI", () => {
  assert.equal(decodeKpiResult(result()).kpi, "start-and-send");
  const { commit: _commit, ...missing } = result();
  assert.throws(() => decodeKpiResult(missing), /start-and-send: .*commit/u);
  assert.throws(
    () => decodeKpiResult({ ...result(), hostname: "x" }),
    /start-and-send: .*hostname/u,
  );
  assert.throws(
    () =>
      decodeKpiResult({
        ...result(),
        series: [{ ...seriesOf("x", "ms", [1]), samples: [] }],
      }),
    /start-and-send: /u,
  );
});

void test("a result may record the published packages it ran, and nothing else of them", () => {
  const product = {
    commit: "c".repeat(40),
    from: "canary",
    versions: { cli: "0.1.0-canary.7", node: "0.1.0-canary.7" },
  };
  assert.deepEqual(decodeKpiResult({ ...result(), product }).product, product);
  assert.throws(
    () =>
      decodeKpiResult({ ...result(), product: { ...product, commit: "x" } }),
    /start-and-send: /u,
  );
  assert.throws(
    () => decodeKpiResult({ ...result(), product: { ...product, host: "x" } }),
    /start-and-send: .*host/u,
  );
});

void test("a written result is its owner's alone and never overwritten", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "kpi-result-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const file = writeKpiResult(directory, decodeKpiResult(result()));
  assert.equal(
    file,
    join(directory, "start-and-send-2026-12-15T023012.345Z.json"),
  );
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(
    () => writeKpiResult(directory, { ...result(), runs: 7 }),
    /EEXIST/u,
  );
  assert.deepEqual(readdirSync(directory), [
    "start-and-send-2026-12-15T023012.345Z.json",
  ]);
  /** @type {{ runs: number }} */
  const written = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(written.runs, 3);
  assert.throws(
    () => writeKpiResult(directory, { ...result(), runs: 0 }),
    /start-and-send: /u,
  );
});

void test("two results in the same minute go to two files", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "kpi-result-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const at = (/** @type {string} */ time, /** @type {number} */ runs) =>
    writeKpiResult(directory, { ...result(), measuredAt: time, runs });
  const first = at("2026-12-15T02:30:01.000Z", 2);
  const second = at("2026-12-15T02:30:59.000Z", 4);
  assert.notEqual(first, second);
  assert.deepEqual(readdirSync(directory).toSorted(), [
    "start-and-send-2026-12-15T023001.000Z.json",
    "start-and-send-2026-12-15T023059.000Z.json",
  ]);
  /** @type {{ runs: number }} */
  const kept = JSON.parse(readFileSync(first, "utf8"));
  assert.equal(kept.runs, 2);
});
