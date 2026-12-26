import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runCommand } from "../../lib/process.mjs";

void test("pnpm native:gate --help prints the usage and exits 0", () => {
  const result = runCommand({
    arguments: ["scripts/quality/native-gate/native-gate.mjs", "--help"],
    command: process.execPath,
    cwd: repositoryRoot,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: pnpm native:gate <package>/u);
});
