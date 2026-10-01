import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeIsolation } from "./isolation.mjs";
import { developmentNodeArguments, requireIsolation } from "./node.mjs";

void test("refuses to run a dev Node in a checkout without isolation", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-dev-node-"));
  try {
    assert.throws(
      () => requireIsolation(root),
      /no dev isolation.*pnpm dev:worktree create <name>/su,
    );
    mkdirSync(join(root, ".cache", "dev"), { recursive: true });
    const isolation = writeIsolation(root, {
      name: "alpha",
      profile: "dev-alpha-0a1b2c",
    });
    assert.deepEqual(requireIsolation(root), isolation);
    assert.deepEqual(developmentNodeArguments(root, isolation), [
      join(root, "services", "node", "dist", "bin", "maia-node.mjs"),
      "--desktop",
      "--profile",
      "dev-alpha-0a1b2c",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
