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

import { writeIsolation } from "./isolation.mjs";
import { developmentNodeArguments, requireIsolation } from "./node.mjs";

void test("refuses to run a dev Node in a checkout without isolation", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-dev-node-"));
  const root = join(sandbox, "worktree");
  try {
    mkdirSync(join(sandbox, "admin"));
    mkdirSync(root);
    assert.throws(
      () => requireIsolation(root),
      /no dev isolation.*pnpm dev:worktree create <name>/su,
    );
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
      "--desktop",
      "--profile",
      "dev-alpha-0a1b2c",
    ]);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
});
