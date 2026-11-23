import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  currentDate,
  entryField,
  quarantined,
  readEntries,
} from "./test-quarantine.mjs";

const node = join(repositoryRoot, "services/node");

const entries = [
  { expires: "2026-12-07", file: "services/node/src/a.test.ts" },
  { expires: "2026-12-01", file: "services/node/scripts/b.test.mjs" },
  { expires: "2026-12-07", file: "packages/protocol/src/c.test.ts" },
];

void test("lists the quarantined files of one package, relative to it", () => {
  assert.deepEqual(quarantined(node, { entries, today: "2026-11-30" }), [
    "src/a.test.ts",
    "scripts/b.test.mjs",
  ]);
  assert.deepEqual(
    quarantined(join(repositoryRoot, "packages/sdk"), {
      entries,
      today: "2026-11-30",
    }),
    [],
  );
});

void test("an entry is listed through its expiry day, so an expired test runs again", () => {
  assert.deepEqual(quarantined(node, { entries, today: "2026-12-01" }), [
    "src/a.test.ts",
    "scripts/b.test.mjs",
  ]);
  assert.deepEqual(quarantined(node, { entries, today: "2026-12-02" }), [
    "src/a.test.ts",
  ]);
  assert.deepEqual(quarantined(node, { entries, today: "2026-12-08" }), []);
});

void test("a folder that shares a name prefix with the package is not the package", () => {
  assert.deepEqual(
    quarantined(node, {
      entries: [
        { expires: "2026-12-07", file: "services/node-extra/a.test.ts" },
      ],
      today: "2026-11-30",
    }),
    [],
  );
});

void test("an entry without a file or an expiry excludes nothing", () => {
  assert.deepEqual(
    quarantined(node, {
      entries: [
        undefined,
        "services/node/src/a.test.ts",
        { file: "services/node/src/a.test.ts" },
        { expires: "2026-12-07" },
      ],
      today: "2026-11-30",
    }),
    [],
  );
});

void test("a field is trimmed, and a missing one is empty", () => {
  assert.equal(entryField({ owner: "  lane  " }, "owner"), "lane");
  assert.equal(entryField({ owner: 7 }, "owner"), "");
  assert.equal(entryField(undefined, "owner"), "");
});

void test("reads the entries list and rejects a file without one", () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-quarantine-"));
  try {
    const file = join(directory, "quarantine.json");
    writeFileSync(file, JSON.stringify({ entries }));
    assert.deepEqual(readEntries(file), entries);
    writeFileSync(file, "{}");
    assert.throws(() => readEntries(file), /must hold an "entries" list/u);
    writeFileSync(file, "not json");
    assert.throws(() => readEntries(file), SyntaxError);
    assert.throws(() => readEntries(join(directory, "absent.json")), /ENOENT/u);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

void test("the committed file reads as a list and the date is the UTC day", () => {
  assert.ok(Array.isArray(readEntries()));
  assert.ok(Array.isArray(quarantined(node)));
  assert.match(currentDate(), /^\d{4}-\d{2}-\d{2}$/u);
});
