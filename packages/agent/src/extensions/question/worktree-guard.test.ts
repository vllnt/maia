import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { insideWorktree } from "./worktree-guard.js";

void test("a path stays inside the worktree once its links resolve", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-guard-"));
  try {
    const worktree = join(root, "worktree");
    mkdirSync(join(worktree, "src"), { recursive: true });
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(worktree, "escape"));
    symlinkSync(join(worktree, "src"), join(worktree, "inner"));
    assert.equal(insideWorktree(worktree, "."), true);
    assert.equal(insideWorktree(worktree, "src/new-file.ts"), true);
    assert.equal(insideWorktree(worktree, join(worktree, "src")), true);
    assert.equal(insideWorktree(worktree, "inner/file.ts"), true);
    assert.equal(insideWorktree(worktree, "escape/secret"), false);
    assert.equal(insideWorktree(worktree, "../outside"), false);
    assert.equal(insideWorktree(worktree, "/etc/hosts"), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
