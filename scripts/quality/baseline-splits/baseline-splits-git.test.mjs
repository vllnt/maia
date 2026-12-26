import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { runGit } from "../change-scope.mjs";
import { checkShrinkOnly } from "../shrink/shrink-only.mjs";

import { splitsSince } from "./baseline-splits.mjs";
import {
  commit,
  documents,
  inRepository,
  kept,
  lines,
  lintNew,
  lintPath,
  one,
  oneMoved,
  original,
  part,
  two,
  twoMoved,
} from "./testing/fixture.mjs";

/** @typedef {import("./testing/fixture.mjs").Counts} Counts */

void test("git that cannot list the change finds no split", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-split-carry-"));
  try {
    const { added, released } = splitsSince(root, "base");
    assert.deepEqual([added, released], [new Set(), new Set()]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * The findings of a change that splits the original into a part and renames
 * `one` and `two` with a line changed, in a repository whose rename limit is 1: git
 * skips the search for renames unless the check lifts the limit.
 * @param {Readonly<{ after: Counts; before: Counts }>} rules
 */
const findingsUnderRenameLimit = ({ after, before }) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository(
    (root, write) => {
      runIsolatedGit({
        arguments: ["config", "diff.renameLimit", "1"],
        cwd: root,
      });
      write(original, lines(10));
      write(part, lines(10, "part"));
      runIsolatedGit({ arguments: ["mv", one, oneMoved], cwd: root });
      write(oneMoved, lines(19, "one"));
      runIsolatedGit({ arguments: ["mv", two, twoMoved], cwd: root });
      write(twoMoved, lines(19, "two"));
      write(lintPath, { effectBoundaries: kept(after), schemaVersion: 2 });
      commit(root);
      findings = checkShrinkOnly(root, "base");
    },
    {
      [one]: lines(20, "one"),
      [two]: lines(20, "two"),
      ...documents({ casts: { [original]: 2 }, rules: kept(before) }),
    },
  );
  return findings;
};

void test("a low rename limit does not turn a renamed file into a new one that takes entries", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [oneMoved]: 1, [original]: 2 },
      before: { [original]: 3 },
    }),
    [lintNew(oneMoved)],
  );
});

void test("a low rename limit does not stop a split from carrying its entries", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [original]: 2, [part]: 1 },
      before: { [original]: 3 },
    }),
    [],
  );
});

void test("a low rename limit keeps the entries of renamed files with them", () => {
  assert.deepEqual(
    findingsUnderRenameLimit({
      after: { [oneMoved]: 1, [original]: 3, [twoMoved]: 1 },
      before: { [one]: 1, [original]: 3, [two]: 1 },
    }),
    [],
  );
});

void test("a diff that warns, as when git skips the search for renames, finds no split", () => {
  /** @param {string} stderr */
  const git = (stderr) => () => ({
    ...runGit(tmpdir(), ["--version"]),
    stderr,
    stdout: `${part}\0`,
  });
  assert.deepEqual(
    splitsSince("unused", "base", git("warning: rename detection skipped"))
      .added,
    new Set(),
  );
  assert.deepEqual(
    splitsSince("unused", "base", git("")).added,
    new Set([part]),
  );
});

/**
 * The findings of a change that shrinks the original and gives `entry`, a
 * path that `add` fills, the entries it freed.
 * @param {string} entry @param {(root: string) => void} add
 */
const findingsForEntryAt = (entry, add) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository((root, write) => {
    write(original, lines(10));
    add(root);
    write(lintPath, {
      effectBoundaries: kept({ [entry]: 1, [original]: 2 }),
      schemaVersion: 2,
    });
    commit(root);
    findings = checkShrinkOnly(root, "base");
  });
  return findings;
};

void test("a new symlink takes no entries from a smaller file", () => {
  const link = "pkg/src/link.ts";
  assert.deepEqual(
    findingsForEntryAt(link, (root) => {
      symlinkSync("sibling.ts", join(root, link));
    }),
    [lintNew(link)],
  );
});

void test("a new submodule takes no entries from a smaller file", () => {
  const submodule = "pkg/submodule";
  assert.deepEqual(
    findingsForEntryAt(submodule, (root) => {
      runIsolatedGit({
        arguments: [
          "update-index",
          "--add",
          "--cacheinfo",
          `160000,${"a".repeat(40)},${submodule}`,
        ],
        cwd: root,
      });
      mkdirSync(join(root, submodule));
    }),
    [lintNew(submodule)],
  );
});

void test("a new executable file takes the entries of a smaller file", () => {
  assert.deepEqual(
    findingsForEntryAt(part, (root) => {
      writeFileSync(join(root, part), lines(10, "part"));
      chmodSync(join(root, part), 0o755);
    }),
    [],
  );
});

void test("a symlink that shrinks hands nothing to a new file", () => {
  const link = "pkg/src/link.ts";
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  inRepository((root, write) => {
    symlinkSync(lines(4, "target"), join(root, link));
    write(lintPath, {
      effectBoundaries: kept({ [link]: 3, [original]: 3 }),
      schemaVersion: 2,
    });
    commit(root);
    runIsolatedGit({ arguments: ["branch", "--force", "base"], cwd: root });
    rmSync(join(root, link));
    symlinkSync(lines(3, "target"), join(root, link));
    write(part, lines(10, "part"));
    write(lintPath, {
      effectBoundaries: kept({ [link]: 1, [original]: 3, [part]: 2 }),
      schemaVersion: 2,
    });
    commit(root);
    findings = checkShrinkOnly(root, "base");
  });
  assert.deepEqual(findings, [lintNew(part)]);
});

/** A git whose call for the modes warns, and whose other calls list `part`. @type {import("./baseline-splits.mjs").Git} */
const warnsOnModes = (_root, arguments_) => ({
  ...runGit(tmpdir(), ["--version"]),
  stderr: arguments_.includes("--raw") ? "warning: modes" : "",
  stdout: `${part}\0`,
});

void test("a diff of the modes that warns finds no split", () => {
  assert.deepEqual(
    splitsSince("unused", "base", warnsOnModes).added,
    new Set(),
  );
});
