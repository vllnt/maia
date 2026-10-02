import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

/**
 * The `.githooks` shims hand over to the worktree's own hook when
 * core.hooksPath points at another checkout, whose copy can be stale.
 */

const hookNames = ["commit-msg", "pre-commit", "pre-push"];

/** @param {string} root */
const commitAll = (root) => {
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--no-verify", "-m", "fixture"],
    cwd: root,
  });
};

/**
 * A clone whose committed hooks are this repository's shims and whose
 * `scripts/hooks/run.mjs` records which hook ran, plus a linked worktree.
 * @param {string} base
 */
const createClone = (base) => {
  const primary = join(base, "primary");
  mkdirSync(join(primary, ".githooks"), { recursive: true });
  mkdirSync(join(primary, "scripts/hooks"), { recursive: true });
  initializeFixtureRepository(primary);
  hookNames.forEach((name) => {
    const target = join(primary, ".githooks", name);
    copyFileSync(join(repositoryRoot, ".githooks", name), target);
    chmodSync(target, 0o755);
  });
  writeFileSync(
    join(primary, "scripts/hooks/run.mjs"),
    'import { appendFileSync } from "node:fs";\nappendFileSync(".hook-ran", `run.mjs ${process.argv[2] ?? ""}\\n`);\n',
  );
  writeFileSync(join(primary, ".gitignore"), ".hook-ran\n");
  commitAll(primary);
  const linked = join(base, "linked");
  runIsolatedGit({
    arguments: ["worktree", "add", "--quiet", "-b", "linked", linked],
    cwd: primary,
  });
  return { linked, primary };
};

/** @param {string} root */
const commitWithHooks = (root) => {
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", "hook proof"],
    cwd: root,
  });
  return readFileSync(join(root, ".hook-ran"), "utf8");
};

void test("a hooks path pinned to another checkout runs the worktree's own hook", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-hook-shim-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  const { linked, primary } = createClone(base);
  // The linked worktree's branch carries a newer pre-commit hook.
  const newer = join(linked, ".githooks", "pre-commit");
  writeFileSync(newer, "#!/bin/sh\nprintf 'linked hook\\n' >> .hook-ran\n");
  chmodSync(newer, 0o755);
  runIsolatedGit({
    arguments: [
      "config",
      "--local",
      "core.hooksPath",
      join(primary, ".githooks"),
    ],
    cwd: primary,
  });

  assert.equal(commitWithHooks(linked), "linked hook\nrun.mjs commit-msg\n");
  assert.equal(
    commitWithHooks(primary),
    "run.mjs pre-commit\nrun.mjs commit-msg\n",
  );
});

void test("a relative hooks path runs the shim's own hook", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-hook-shim-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  const { linked, primary } = createClone(base);
  runIsolatedGit({
    arguments: ["config", "--local", "core.hooksPath", ".githooks"],
    cwd: primary,
  });
  assert.equal(
    commitWithHooks(linked),
    "run.mjs pre-commit\nrun.mjs commit-msg\n",
  );
});
