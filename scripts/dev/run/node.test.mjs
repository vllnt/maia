import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeIsolation } from "../isolation.mjs";

import { developmentNodeArguments, requireIsolation } from "./node.mjs";

void test("runs a dev Node under its own profile in a worktree another tool made", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-dev-node-"));
  const root = join(sandbox, "worktree");
  try {
    mkdirSync(join(sandbox, "admin"));
    mkdirSync(root);
    writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
    writeFileSync(join(root, ".git"), `gitdir: ${join(sandbox, "admin")}\n`);
    const isolation = requireIsolation(root);
    assert.match(isolation.profile, /^dev-worktree-[0-9a-f]{6}$/u);
    assert.equal(isolation.maiaHome, join(root, ".cache", "dev", "maia-home"));
    assert.equal(existsSync(isolation.maiaHome), true);
    assert.deepEqual(requireIsolation(root), isolation);
    mkdirSync(join(sandbox, "main", ".git"), { recursive: true });
    assert.throws(
      () => requireIsolation(join(sandbox, "main")),
      /not a linked worktree/u,
    );
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});

void test("refuses to run a dev Node outside a linked worktree", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-dev-node-"));
  const root = join(sandbox, "worktree");
  try {
    mkdirSync(join(sandbox, "admin"));
    mkdirSync(root);
    assert.throws(
      () => requireIsolation(root),
      /not a linked worktree.*pnpm dev:worktree create <name>/su,
    );
    writeFileSync(join(sandbox, "admin", "commondir"), ".\n");
    writeFileSync(join(root, ".git"), `gitdir: ${join(sandbox, "admin")}\n`);
    const isolation = writeIsolation(root, {
      name: "alpha",
      profile: "dev-alpha-0a1b2c",
    });
    rmSync(isolation.maiaHome, { recursive: true });
    assert.deepEqual(requireIsolation(root), isolation);
    assert.equal(existsSync(isolation.maiaHome), true);
    assert.deepEqual(developmentNodeArguments(root, isolation), [
      join(root, "services", "node", "dist", "bin", "maia-node.mjs"),
      "--profile",
      "dev-alpha-0a1b2c",
    ]);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});
