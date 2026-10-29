import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import { resultsDirectory } from "./runner.mjs";

void test("refuses an external results directory inside the repository before any run", (context) => {
  const variable = "MAIA_TERMINAL_RESULTS";
  const before = process.env[variable];
  context.after(() => {
    if (before === undefined) Reflect.deleteProperty(process.env, variable);
    else process.env[variable] = before;
  });
  process.env[variable] = `${repositoryRoot}/.artifacts/terminal`;
  assert.throws(() => resultsDirectory(), /outside the repository/u);
  process.env[variable] = repositoryRoot;
  assert.throws(() => resultsDirectory(), /outside the repository/u);
  process.env[variable] = `${repositoryRoot}/../outside`;
  assert.ok(!resultsDirectory().startsWith(`${repositoryRoot}/`));
});

void test("refuses an external results directory that a symlink puts inside the repository", (context) => {
  const variable = "MAIA_TERMINAL_RESULTS";
  const before = process.env[variable];
  const outside = mkdtempSync(join(tmpdir(), "maia-terminal-link-"));
  context.after(() => {
    if (before === undefined) Reflect.deleteProperty(process.env, variable);
    else process.env[variable] = before;
    rmSync(outside, { force: true, recursive: true });
  });
  symlinkSync(repositoryRoot, join(outside, "repository"));
  process.env[variable] = join(outside, "repository", ".artifacts", "terminal");
  assert.throws(() => resultsDirectory(), /outside the repository/u);
});
