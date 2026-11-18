import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { checkRoadmap, sliceColumns } from "./roadmap-policy.mjs";

const header = `| ${sliceColumns.join(" | ")} |\n|${"---|".repeat(sliceColumns.length)}`;
/** @param {ReadonlyArray<string>} rows */
const roadmap = (rows) => `# Roadmap\n\n${header}\n${rows.join("\n")}\n`;
const good =
  "| A1 | Slice | `cmd` exits 0 | 0 findings | a bad input exits 1 | — | none | runtime | Planned |";
const dependent =
  "| A2 | Slice | `cmd` exits 0 | 1 receipt | a stale revision is refused | A1, D-228, Q4 | consequential | agents | Blocked (owner action) |";

void test("the repository roadmap gives every slice a full definition of done", () => {
  assert.deepEqual(
    checkRoadmap(readFileSync(join(repositoryRoot, "ROADMAP.md"), "utf8")),
    [],
  );
});

void test("complete rows pass", () => {
  assert.deepEqual(checkRoadmap(roadmap([good, dependent])), []);
});

void test("a row without a measurable KPI target fails", () => {
  const findings = checkRoadmap(
    roadmap([good.replace("0 findings", "fast enough")]),
  );
  assert.deepEqual(findings, [
    "ROADMAP.md:5: A1 needs a measurable KPI target (a number)",
  ]);
});

void test("an empty failure path and a short row fail", () => {
  const findings = checkRoadmap(
    roadmap([
      good.replace("a bad input exits 1", ""),
      "| A3 | Slice | check | 1 | fail | — | none | runtime |",
    ]),
  );
  assert.deepEqual(findings, [
    "ROADMAP.md:5: A1 has an empty Failure path",
    "ROADMAP.md:6: has 8 cells; a slice row needs 9",
  ]);
});

void test("an unknown dependency, mutation class, lane or state fails", () => {
  const findings = checkRoadmap(
    roadmap([
      good,
      "| A2 | Slice | check | 1 | fail | A9 | write | web | Done |",
      "| A3 | Slice | check | 1 | fail | A1 | none | ui | Blocked |",
    ]),
  );
  assert.deepEqual(findings, [
    'ROADMAP.md:6: A2 depends on "A9", which is no slice ID, decision (D-…) or owner question (Q…)',
    "ROADMAP.md:6: A2 Mutation must be one of consequential, mutation, none, read",
    "ROADMAP.md:6: A2 Lane must be one of agents, clients, runtime, ui",
    "ROADMAP.md:6: A2 State must start with one of On main, Review, Planned, Blocked",
    "ROADMAP.md:7: A3 is Blocked; name the blocker in parentheses",
  ]);
});

void test("a repeated ID and a table with old columns fail", () => {
  const findings = checkRoadmap(
    `${roadmap([good, good])}\n| ID | Slice | Check | Depends | Lane | State |\n`,
  );
  assert.deepEqual(findings, [
    "ROADMAP.md:8: a slice table needs the columns | ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |",
    "ROADMAP.md:6: A1 repeats the slice on line 5",
  ]);
});

void test("a roadmap with no slice table fails closed", () => {
  assert.deepEqual(checkRoadmap("# Roadmap\n"), [
    "ROADMAP.md: no slice table found",
  ]);
});
