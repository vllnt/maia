import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  activeEntries,
  currentDate,
  entryField,
  excusedFailureLine,
  excuseQuarantinedFailure,
  excusingEntry,
  readEntries,
  withQuarantine,
} from "./test-quarantine.mjs";

const file = "services/node/src/a.test.ts";
const entry = {
  expires: "2026-12-07",
  file,
  fix: "FLAKE-A",
  owner: "lane-runtime",
  test: "outer > inner > waits on a socket",
};
const entries = [
  entry,
  { ...entry, expires: "2026-12-01", test: "outer > ended" },
  { ...entry, file: "services/node/src/b.test.ts", test: "other" },
];

void test("a file's entries excuse a failure through their expiry day, and no longer", () => {
  assert.deepEqual(
    activeEntries({ entries, file, today: "2026-12-01" }).map((active) =>
      entryField(active, "test"),
    ),
    ["outer > inner > waits on a socket", "outer > ended"],
  );
  assert.deepEqual(
    activeEntries({ entries, file, today: "2026-12-02" }).map((active) =>
      entryField(active, "test"),
    ),
    ["outer > inner > waits on a socket"],
  );
  assert.deepEqual(activeEntries({ entries, file, today: "2026-12-08" }), []);
});

void test("an entry excuses its own test of its own file alone", () => {
  const excuse = (/** @type {string} */ path, /** @type {string} */ name) =>
    excusingEntry({ entries, file: path, test: name, today: "2026-12-01" });
  assert.equal(excuse(file, entry.test), entry);
  assert.equal(excuse(file, "outer > inner"), undefined);
  assert.equal(excuse("services/node/src/b.test.ts", entry.test), undefined);
  assert.equal(
    excusingEntry({
      entries,
      file,
      test: "outer > ended",
      today: "2026-12-02",
    }),
    undefined,
  );
});

void test("an entry without a file, a test or an expiry excuses nothing", () => {
  [
    undefined,
    file,
    { ...entry, test: " " },
    { ...entry, expires: undefined },
    { ...entry, file: undefined },
  ].forEach((bad) => {
    assert.deepEqual(
      activeEntries({ entries: [bad], file, today: "2026-11-30" }),
      [],
    );
  });
});

void test("the warning names the test, the failure, the expiry, the owner and the fix row, on one line", () => {
  assert.equal(
    excusedFailureLine(entry, "Error: 100% timed out\nat line 2"),
    "::warning title=Quarantined test failed::services/node/src/a.test.ts > outer > inner > waits on a socket: Error: 100%25 timed out%0Aat line 2 (quarantined until 2026-12-07, owner lane-runtime, fix ROADMAP row FLAKE-A)",
  );
});

/**
 * A Vitest test task in `file`, under the suites `outer > inner`.
 * @param {string} name @param {string} state
 */
const task = (name, state) => {
  const testFile = {
    filepath: `/repository/${file}`,
    name: "a.test.ts",
    type: "suite",
  };
  const outer = { name: "outer", suite: testFile, type: "suite" };
  const inner = { name: "inner", suite: outer, type: "suite" };
  return {
    file: testFile,
    name,
    result: {
      errors: [{ message: "timed out", stack: "Error: timed out\n at x" }],
      state,
    },
    suite: inner,
    type: "test",
  };
};

/** @param {string} today */
const context = (today) => {
  /** @type {Array<string>} */
  const lines = [];
  return {
    lines,
    value: {
      entries,
      root: "/repository",
      today,
      write: (/** @type {string} */ line) => {
        lines.push(line);
      },
    },
  };
};

void test("a quarantined failure passes without its errors and is reported as a warning", () => {
  const failed = task("waits on a socket", "fail");
  const { lines, value } = context("2026-12-01");
  excuseQuarantinedFailure(failed, value);
  assert.deepEqual(failed.result, {
    note: "quarantined: failed, reported as a warning",
    state: "pass",
  });
  assert.deepEqual(lines, [
    "Error: timed out\n at x\n",
    `${excusedFailureLine(entry, "Error: timed out")}\n`,
  ]);
});

/**
 * Asserts that the quarantine changes nothing in a task, and says nothing.
 * @param {string} name @param {string} state @param {string} today
 */
const assertUnchanged = (name, state, today) => {
  const candidate = task(name, state);
  const { lines, value } = context(today);
  excuseQuarantinedFailure(candidate, value);
  assert.deepEqual(candidate, task(name, state));
  assert.deepEqual(lines, []);
};

void test("a pass, another test's failure and an expired entry's failure are left as they are", () => {
  assertUnchanged("waits on a socket", "pass", "2026-12-01");
  assertUnchanged("something else", "fail", "2026-12-01");
  assertUnchanged("waits on a socket", "fail", "2026-12-08");
});

void test("a failed suite is never excused", () => {
  const suite = { ...task("waits on a socket", "fail"), type: "suite" };
  const { value } = context("2026-12-01");
  excuseQuarantinedFailure(suite, value);
  assert.equal(suite.result.state, "fail");
});

void test("the quarantine runner keeps its base runner's work after each task", () => {
  /** @type {Array<string>} */
  const seen = [];
  class Base {
    /** @param {{ name: string }} finished */
    onAfterRunTask(finished) {
      seen.push(finished.name);
      return "base result";
    }
  }
  const finished = task("not quarantined", "pass");
  assert.equal(
    new (withQuarantine(Base))().onAfterRunTask(finished),
    "base result",
  );
  assert.deepEqual(seen, ["not quarantined"]);
  assert.equal(finished.result.state, "pass");
});

void test("a field is trimmed, and a missing one is empty", () => {
  assert.equal(entryField({ owner: "  lane  " }, "owner"), "lane");
  assert.equal(entryField({ owner: 7 }, "owner"), "");
  assert.equal(entryField(undefined, "owner"), "");
});

void test("reads the entries list and refuses a file without one", (context_) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-quarantine-"));
  context_.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const path = join(directory, "quarantine.json");
  writeFileSync(path, JSON.stringify({ entries: [entry] }));
  assert.deepEqual(readEntries(path), [entry]);
  writeFileSync(path, JSON.stringify({ entries: "none" }));
  assert.throws(() => readEntries(path), /must hold an "entries" list/u);
  writeFileSync(path, "not json");
  assert.throws(() => readEntries(path), SyntaxError);
  assert.throws(() => readEntries(join(directory, "absent.json")), /ENOENT/u);
  assert.ok(Array.isArray(readEntries()));
});

void test("today is a UTC day", () => {
  assert.match(currentDate(), /^\d{4}-\d{2}-\d{2}$/u);
});
