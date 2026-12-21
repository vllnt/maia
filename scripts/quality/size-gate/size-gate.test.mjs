import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  applyAcceptances,
  checkChange,
  checkStrict,
  measureTree,
  parseArguments,
  parseRenames,
  violations,
} from "./size-gate.mjs";

const fileNames = (/** @type {number} */ count) =>
  Array.from({ length: count }, (_, index) => `file-${String(index)}.ts`);

/** A fixture repository removed after the test. @param {import("node:test").TestContext} context */
const fixtureRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-size-gate-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  /** @param {string} path @param {number} length */
  const write = (path, length) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    const text = Array.from({ length }, (_, line) => `line ${String(line)}\n`);
    writeFileSync(join(root, path), text.join(""));
  };
  /** @param {string} folder @param {number} count */
  const fill = (folder, count) => {
    fileNames(count).forEach((name) => {
      write(`${folder}/${name}`, 1);
    });
  };
  /** git mv into a folder that may not exist yet. @param {string} from @param {string} to */
  const move = (from, to) => {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    git(["mv", from, to]);
  };
  const commit = (/** @type {string} */ message) => {
    git(["add", "--all"]);
    git(["commit", "--quiet", "--message", message]);
    return git(["rev-parse", "HEAD"]);
  };
  return { commit, fill, git, move, root, write };
};

void test("counts direct tracked files under the code roots, and code lines repo-wide", (context) => {
  const { commit, fill, root, write } = fixtureRepository(context);
  fill("services/full", 10);
  write("services/full/README.md", 3);
  fill("docs/guide", 11);
  write("tool.mjs", 401);
  write("notes.md", 500);
  write("packages/p/src/edge.ts", 400);
  write("crates/c/src/main.rs", 401);
  const head = commit("fixture");
  const sizes = measureTree(root, head);
  assert.equal(sizes.folders.get("services/full"), 11);
  assert.equal(sizes.folders.has("docs/guide"), false);
  assert.equal(sizes.lines.get("tool.mjs"), 401);
  assert.equal(sizes.lines.has("notes.md"), false);
  assert.deepEqual(violations(sizes), {
    files: [
      ["crates/c/src/main.rs", 401],
      ["tool.mjs", 401],
    ],
    folders: [["services/full", 11]],
  });
  const strict = checkStrict(root, head);
  assert.equal(strict.fails, true);
  assert.match(strict.text, /1 folders over 10 files, 2 files over 400 lines/u);
  assert.match(strict.text, /^folder services\/full: 11 files$/mu);
});

/**
 * A base with one folder at the limit, one over it, one file at the limit
 * and one over it; each case branches from it.
 * @param {import("node:test").TestContext} context
 * @param {number} [bigFolderSize]
 */
const baseRepository = (context, bigFolderSize = 12) => {
  const repository = fixtureRepository(context);
  repository.fill("services/small", 10);
  repository.fill("services/big", bigFolderSize);
  repository.write("packages/p/src/edge.ts", 400);
  repository.write("packages/p/src/big.ts", 450);
  const base = repository.commit("base");
  /**
   * Runs one change on a branch of its own from the base.
   * @param {string} name @param {() => void} change
   * @param {Readonly<{ description?: string; message?: string }>} [options]
   */
  const caseOf = (name, change, options = {}) => {
    repository.git(["checkout", "--quiet", "-B", name, base]);
    change();
    const { description = "", message = name } = options;
    const head = repository.commit(message);
    return checkChange(repository.root, { base, description, head });
  };
  return { ...repository, base, caseOf };
};

void test("fails a new folder over the limit and a folder over it that gains files", (context) => {
  const { caseOf, write } = baseRepository(context);
  const eleventh = caseOf("eleventh", () => {
    write("services/small/file-10.ts", 1);
  });
  assert.equal(eleventh.fails, true);
  assert.match(
    eleventh.text,
    /services\/small has 11 files, over the limit of 10/u,
  );
  const gaining = caseOf("gaining", () => {
    write("services/big/file-12.ts", 1);
  });
  assert.equal(gaining.fails, true);
  assert.match(gaining.text, /services\/big grows from 12 to 13 files/u);
});

void test("fails a file that crosses the limit and a file over it that grows", (context) => {
  const { caseOf, write } = baseRepository(context);
  const crossing = caseOf("crossing", () => {
    write("packages/p/src/edge.ts", 401);
  });
  assert.equal(crossing.fails, true);
  assert.match(crossing.text, /packages\/p\/src\/edge\.ts has 401 lines/u);
  const growing = caseOf("growing", () => {
    write("packages/p/src/big.ts", 451);
  });
  assert.equal(growing.fails, true);
  assert.match(growing.text, /big\.ts grows from 450 to 451 lines/u);
  const created = caseOf("created", () => {
    write("packages/p/src/new.ts", 401);
  });
  assert.equal(created.fails, true);
});

void test("passes existing violations that stay or shrink", (context) => {
  const { caseOf, git, write } = baseRepository(context);
  const shrinking = caseOf("shrinking", () => {
    write("packages/p/src/big.ts", 440);
    git(["rm", "--quiet", "services/big/file-0.ts"]);
  });
  assert.equal(shrinking.fails, false, shrinking.text);
  assert.match(
    shrinking.text,
    /1 folders over 10 files and 1 files over 400 lines remain/u,
  );
});

void test("passes a pure split and judges a moved file or folder against its old path", (context) => {
  const { caseOf, git, move, write } = baseRepository(context);
  const split = caseOf("split", () => {
    git(["rm", "--quiet", "packages/p/src/big.ts"]);
    write("packages/p/src/big/first.ts", 225);
    write("packages/p/src/big/second.ts", 225);
  });
  assert.equal(split.fails, false, split.text);
  git(["config", "core.quotePath", "true"]);
  ["big.ts", "café.ts"].forEach((name) => {
    const moved = caseOf("moved-file", () => {
      move("packages/p/src/big.ts", `packages/q/${name}`);
    });
    assert.equal(moved.fails, false, moved.text);
  });
  const movedFolder = caseOf("moved-folder", () => {
    move("services/big", "services/moved");
  });
  assert.equal(movedFolder.fails, false, movedFolder.text);
  const growth = caseOf("grown-after-move", () => {
    move("services/big", "services/moved");
    write("services/moved/file-12.ts", 1);
  });
  assert.equal(growth.fails, true);
  assert.match(growth.text, /services\/moved grows from 12 to 13 files/u);
});

void test("judges a new folder split out of a folder that stays on its own count", (context) => {
  const { caseOf, fill, move } = baseRepository(context);
  const result = caseOf("new-beside", () => {
    move("services/big/file-0.ts", "services/new/moved.ts");
    fill("services/new", 10);
  });
  assert.equal(result.fails, true);
  assert.match(
    result.text,
    /services\/new has 11 files, over the limit of 10/u,
  );
});

void test("a split cannot duplicate an oversized folder by renaming it", (context) => {
  const { caseOf, move } = baseRepository(context, 23);
  const split = caseOf("split-and-move", () => {
    move("services/big", "services/moved");
    fileNames(11).forEach((name) => {
      move(`services/moved/${name}`, `services/new/${name}`);
    });
  });
  assert.equal(split.fails, true, split.text);
  assert.match(split.text, /services\/new has 11 files/u);
});

void test("reads each rename record as its new and old path", () => {
  const records = ["R100", "old.ts", "new.ts", "R090", "x", "y", ""];
  const renames = parseRenames(records.join("\0"));
  assert.deepEqual([...renames.keys()], ["new.ts", "y"]);
  assert.deepEqual([...renames.values()], ["old.ts", "x"]);
  assert.deepEqual([...parseRenames("")], []);
});

void test("parses branch, landed and strict checks and rejects mixed modes", () => {
  const defaults = {
    base: "origin/main",
    eachCommit: false,
    head: "HEAD",
    revision: "HEAD",
  };
  assert.equal(parseArguments(["--each-commit"]).eachCommit, true);
  assert.throws(() => parseArguments(["--strict", "--each-commit"]), /Usage/u);
  assert.deepEqual(parseArguments([]), { ...defaults, strict: false });
  assert.deepEqual(parseArguments(["--base", "HEAD^1"]), {
    ...defaults,
    base: "HEAD^1",
    strict: false,
  });
  assert.deepEqual(parseArguments(["--strict", "--rev", "abc"]), {
    ...defaults,
    revision: "abc",
    strict: true,
  });
  assert.throws(
    () => parseArguments(["--strict", "--base", "x"]),
    /Usage: pnpm check:size/u,
  );
  assert.throws(() => parseArguments(["--rev", "x"]), /Usage/u);
  assert.throws(() => parseArguments(["--base"]), /Usage/u);
  assert.throws(() => parseArguments(["main"]), /Usage/u);
});

const growBig = "packages/p/src/big.ts";
const accepting = (/** @type {string} */ line) =>
  `grow it\n\nSize-Accepted: ${line}`;

/** @param {import("node:test").TestContext} context */
const growingRepository = (context) => {
  const repository = baseRepository(context);
  const grow = () => {
    repository.write(growBig, 451);
  };
  return { ...repository, grow };
};

void test("accepts the growth of an existing offender with a line naming its path and a reason", (context) => {
  const { caseOf, grow, write } = growingRepository(context);
  assert.equal(caseOf("bare", grow).fails, true);
  const committed = caseOf("committed", grow, {
    message: accepting(`${growBig} the fix cannot wait for the split`),
  });
  assert.equal(committed.fails, false, committed.text);
  assert.match(
    committed.text,
    /grows from 450 to 451 lines .*Accepted: the fix cannot wait for the split/u,
  );
  const described = caseOf("described", grow, {
    description: `What changes.\n\nSize-Accepted: ${growBig} a required regression test`,
  });
  assert.equal(described.fails, false, described.text);
  const folder = caseOf(
    "folder",
    () => {
      write("services/big/file-12.ts", 1);
    },
    { message: accepting("services/big a prerequisite split") },
  );
  assert.equal(folder.fails, false, folder.text);
});

void test("refuses an acceptance outside the last paragraph or naming another path", (context) => {
  const { caseOf, grow } = growingRepository(context);
  const elsewhere = caseOf("elsewhere", grow, {
    description: `What changes.\n\nSize-Accepted: ${growBig} too early\n\nThe end.`,
  });
  assert.equal(elsewhere.fails, true);
  const wrongPath = caseOf("wrong-path", grow, {
    message: accepting("packages/p/src/bigger.ts the fix"),
  });
  assert.equal(wrongPath.fails, true);
  assert.match(wrongPath.text, /big\.ts grows from 450 to 451 lines/u);
  assert.match(
    wrongPath.text,
    /names packages\/p\/src\/bigger\.ts, which does not grow/u,
  );
});

void test("never accepts a new violation, and refuses a line without a reason", (context) => {
  const { caseOf, write } = baseRepository(context);
  const crossing = caseOf(
    "crossing",
    () => {
      write("packages/p/src/edge.ts", 401);
    },
    { message: accepting("packages/p/src/edge.ts urgent") },
  );
  assert.equal(crossing.fails, true);
  assert.match(crossing.text, /edge\.ts has 401 lines/u);
  assert.match(
    crossing.text,
    /names packages\/p\/src\/edge\.ts, which does not grow/u,
  );
  assert.deepEqual(
    applyAcceptances([{ grows: true, path: growBig, text: "grows" }], [growBig])
      .unusable,
    [`"Size-Accepted: ${growBig}" needs a path and a reason.`],
  );
});

void test("does not carry an acceptance to a later change of the same path", (context) => {
  const { base, commit, grow, root, write } = growingRepository(context);
  grow();
  const landed = commit(accepting(`${growBig} the first fix`));
  assert.equal(checkChange(root, { base, head: landed }).fails, false);
  write(growBig, 452);
  const head = commit("a second fix");
  const second = checkChange(root, { base: landed, head });
  assert.equal(second.fails, true);
  assert.match(second.text, /big\.ts grows from 451 to 452 lines/u);
  const push = checkChange(root, { base, eachCommit: true, head });
  assert.equal(push.fails, true, push.text);
  assert.match(push.text, /big\.ts grows from 451 to 452 lines/u);
});

void test("a later split in the same push keeps the first commit's acceptance valid", (context) => {
  const { base, commit, grow, root, write } = growingRepository(context);
  grow();
  commit(accepting(`${growBig} the first fix`));
  write(growBig, 225);
  write("packages/p/src/part.ts", 226);
  const head = commit("split the file");
  const push = checkChange(root, { base, eachCommit: true, head });
  assert.equal(push.fails, false, push.text);
  assert.match(push.text, /Accepted: the first fix/u);
});

/** Fails, never skips, when a checkout lacks the history these tests read. @param {string} revision */
const requireCommit = (revision) => {
  assert.equal(
    runIsolatedGit({
      arguments: ["cat-file", "-t", revision],
      cwd: repositoryRoot,
    }).trim(),
    "commit",
    `${revision} is missing: these tests need the full history (fetch-depth: 0).`,
  );
};

void test("counts 199 folders and 1,075 files over their limits at 7132c261d", () => {
  requireCommit("7132c261d");
  const { files, folders } = violations(
    measureTree(repositoryRoot, "7132c261d"),
  );
  assert.deepEqual([folders.length, files.length], [199, 1075]);
});

void test("replays eight landed changes with the verdicts the gate gives them", () => {
  const verdicts = [
    ["7132c261d", true],
    ["c854b78dc", true],
    ["80524d5b4", false],
    ["4cb06dbcd", false],
    ["ae9f3ba48", true],
    ["6cc4f1e8b", false],
    ["4eaddbedc", true],
    ["bb8f3256c", false],
  ];
  verdicts.forEach(([revision = "", fails]) => {
    requireCommit(String(revision));
    const head = String(revision);
    const change = checkChange(repositoryRoot, { base: `${head}^`, head });
    assert.equal(change.fails, fails, head);
  });
});
