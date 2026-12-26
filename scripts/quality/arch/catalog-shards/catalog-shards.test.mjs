import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  lockNamesOf,
  placementOf,
  pruneEmptyFolders,
  shardCapacity,
} from "./catalog-shards.mjs";

/** @param {number} count */
const domainsOf = (count) =>
  Array.from(
    { length: count },
    (_, index) => `domain-${String(index).padStart(2, "0")}`,
  );

/** @param {string} name */
const folderOf = (name) => name.slice(0, name.indexOf("/"));

/** @param {ReadonlyArray<string>} names @param {string} folder */
const countIn = (names, folder) =>
  names.filter((name) => folderOf(name) === folder).length;

/** Runs the body in an empty temporary folder with the files at those paths. @param {ReadonlyArray<string>} paths @param {(root: string) => void} body */
const withFiles = (paths, body) => {
  const root = mkdtempSync(join(tmpdir(), "catalog-shards-"));
  try {
    paths.forEach((path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "{}");
    });
    body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("places the sorted domains ten to a shard folder, in whatever order they come", () => {
  const domains = domainsOf(25);
  const names = domains.map(placementOf(domains));
  assert.deepEqual(names, domains.map(placementOf(domains.toReversed())));
  assert.equal(names[0], "shard-01/domain-00.lock.json");
  assert.equal(names[24], "shard-03/domain-24.lock.json");
  const folders = [...new Set(names.map(folderOf))];
  assert.deepEqual(
    folders.map((folder) => countIn(names, folder)),
    [shardCapacity, shardCapacity, 5],
  );
});

void test("a new domain that sorts first moves at most one file out of each folder", () => {
  const before = domainsOf(25);
  const after = ["aaa", ...before];
  const placeBefore = placementOf(before);
  const placeAfter = placementOf(after);
  const moved = before.filter(
    (domain) => placeBefore(domain) !== placeAfter(domain),
  );
  assert.equal(moved.length, 2);
  assert.deepEqual(
    moved.map((domain) => folderOf(placeBefore(domain))),
    ["shard-01", "shard-02"],
  );
  assert.equal(countIn(after.map(placeAfter), "shard-01"), shardCapacity);
});

void test("lists the lock files in any folder as sorted / paths, and nothing else", () => {
  withFiles(
    [
      "b.lock.json",
      "shard-02/deeper/c.lock.json",
      "shard-01/a.lock.json",
      "shard-01/notes.txt",
      "manifest.json",
    ],
    (root) => {
      assert.deepEqual(lockNamesOf(root), [
        "b.lock.json",
        "shard-01/a.lock.json",
        "shard-02/deeper/c.lock.json",
      ]);
    },
  );
});

void test("lists no lock file of a folder that does not exist", () => {
  withFiles([], (root) => {
    assert.deepEqual(lockNamesOf(join(root, "missing")), []);
  });
});

void test("removes the empty folders under a folder and keeps every folder that holds a file", () => {
  withFiles(["kept/a.lock.json", "manifest.json"], (root) => {
    mkdirSync(join(root, "emptied"));
    pruneEmptyFolders(root);
    assert.equal(existsSync(join(root, "emptied")), false);
    assert.equal(existsSync(join(root, "kept/a.lock.json")), true);
    assert.equal(existsSync(join(root, "manifest.json")), true);
  });
});
