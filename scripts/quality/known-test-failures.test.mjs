import assert from "node:assert/strict";
import test from "node:test";

import {
  checkKnownFailures,
  parseKnownFailures,
  roadmapRows,
} from "./known-test-failures.mjs";

const entry = {
  host: "darwin",
  reason: "macOS adds __CF_USER_TEXT_ENCODING to a child's environment",
  row: "DX-HOST-1",
  test: "scripts/dev/lab/lab.test.mjs > runs the CLI",
};

/** @param {Partial<import("./known-test-failures.mjs").KnownFailuresInput>} input */
const check = (input) =>
  checkKnownFailures({
    entries: [entry],
    exists: (path) => path === "scripts/dev/lab/lab.test.mjs",
    rows: new Set(["DX-HOST-1"]),
    ...input,
  });

void test("a well-formed entry the base lists passes", () => {
  assert.deepEqual(check({ baseEntries: [entry] }), []);
  // A base without the file accepts every entry: the list starts there.
  assert.deepEqual(check({}), []);
});

void test("the list only shrinks: an entry the base lacks fails, a removed one passes", () => {
  assert.deepEqual(check({ baseEntries: [] }), [
    "scripts/quality/known-test-failures.json: entry 1: the base does not list it, and the list only shrinks: fix the test instead",
  ]);
  assert.deepEqual(check({ baseEntries: [entry], entries: [] }), []);
  // The same test on another host is a new entry.
  assert.equal(check({ baseEntries: [{ ...entry, host: "linux" }] }).length, 1);
});

void test("every entry names a tracked test, a platform, a reason and a ROADMAP.md row", () => {
  const findings = check({
    entries: [
      {
        host: "macos",
        reason: "",
        row: "NOPE-1",
        test: "scripts/gone.test.mjs > name",
      },
    ],
  });
  assert.deepEqual(
    findings.map(
      (finding) => finding.replace(/^.*entry 1: /u, "").split(/[,;]/u)[0],
    ),
    [
      'test must be "<tracked file> > <test name>"',
      "host must be a process.platform value",
      "reason is missing",
      'row "NOPE-1" is not a row of ROADMAP.md',
    ],
  );
  assert.equal(
    check({ entries: [{ ...entry, test: "scripts/dev/lab/lab.test.mjs" }] })
      .length,
    1,
  );
});

void test("the rows are the IDs of ROADMAP.md's tables", () => {
  const rows = roadmapRows(
    "| ID | Slice |\n|---|---|\n| DX-HOST-1 | text |\n| PREPUSH-CONTRACT | text |\n| CICD-2 | x |\n",
  );
  assert.deepEqual([...rows], ["DX-HOST-1", "PREPUSH-CONTRACT", "CICD-2"]);
});

void test("a file without an entries list is refused", () => {
  assert.throws(() => parseKnownFailures("{}"), /must hold an "entries" list/u);
  assert.deepEqual(
    parseKnownFailures('{ "entries": [{ "host": " darwin " }] }'),
    [{ host: "darwin", reason: "", row: "", test: "" }],
  );
});
