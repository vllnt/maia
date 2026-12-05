import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  defaultSuites,
  findMetric,
  metricCatalog,
  parseSuites,
  suites,
} from "./catalog.mjs";

void test("gives every metric one ID, an owner, a unit and a sane policy", () => {
  const ids = metricCatalog.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  metricCatalog.forEach((metric) => {
    assert.match(metric.id, /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/u, metric.id);
    assert.ok(metric.owner.length > 0, metric.id);
    assert.ok(metric.description.length > 0, metric.id);
    assert.ok(suites.includes(metric.suite), metric.id);
    [metric.warn, metric.fail].forEach((threshold) => {
      if (threshold === undefined) return;
      assert.ok(threshold.absolute >= 0 && threshold.relative >= 0, metric.id);
    });
    if (metric.warn !== undefined && metric.fail !== undefined) {
      assert.ok(metric.fail.absolute >= metric.warn.absolute, metric.id);
      assert.ok(metric.fail.relative >= metric.warn.relative, metric.id);
    }
  });
  assert.equal(findMetric("cli.standalone.bytes")?.unit, "bytes");
  assert.equal(findMetric("no.such.metric"), undefined);
});

void test("never lets wall time fail a run on its change", () => {
  metricCatalog
    .filter(({ noise }) => noise === "timing")
    .forEach((metric) => {
      assert.equal(metric.fail, undefined, metric.id);
    });
});

void test("gives the Node's idle base alone a ceiling, and no other rule (D-177)", () => {
  assert.deepEqual(
    metricCatalog
      .filter(({ ceiling }) => ceiling !== undefined)
      .map(({ id }) => id),
    ["terminal.node.base.bytes"],
  );
  const base = findMetric("terminal.node.base.bytes");
  assert.equal(base?.warn, undefined);
  assert.equal(base?.fail, undefined);
});

void test("parses suite lists and rejects unknown ones", () => {
  assert.deepEqual(
    parseSuites("all"),
    suites.filter((suite) => suite !== "terminal" && suite !== "lists"),
  );
  assert.deepEqual(parseSuites("terminal"), ["terminal"]);
  assert.deepEqual(parseSuites("lists"), ["lists"]);
  assert.deepEqual(parseSuites("size,health"), ["size", "health"]);
  assert.deepEqual(parseSuites("size,size"), ["size"]);
  assert.throws(() => parseSuites("size,speed"), /Unknown suite speed/u);
  assert.deepEqual(defaultSuites, ["size", "health", "startup"]);
});

void test("docs/contributing/benchmarks.mdx lists every metric of the catalog", () => {
  const documentation = readFileSync(
    join(repositoryRoot, "docs/contributing/benchmarks.mdx"),
    "utf8",
  );
  const missing = metricCatalog
    .map(({ id }) => id)
    .filter((id) => !documentation.includes(`\`${id}\``));
  assert.deepEqual(missing, []);
});
