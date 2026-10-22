import assert from "node:assert/strict";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { parseGateArguments, planGate } from "./check-changed.mjs";

const environment = { ["MAIA_HOME"]: "/tmp/maia-check-home" };

/** @param {import("./change-scope.mjs").ChangeScope} scope */
const plan = (scope) =>
  planGate({
    base: "origin/main",
    changedPaths: ["README.md", "turbo.json", "deleted/file.ts"],
    environment,
    root: repositoryRoot,
    scope,
  });

void test("documentation changes run the format and policy checks", () => {
  const steps = plan({ kind: "none", reason: "docs" });
  assert.deepEqual(
    steps.map(({ name }) => name),
    [
      "format (2 changed file(s))",
      "lint policy",
      "documentation policy",
      "growth budget",
    ],
  );
  assert.deepEqual(steps[0]?.arguments.slice(-2), ["README.md", "turbo.json"]);
  assert.deepEqual(steps.at(-1)?.arguments.slice(-2), [
    "--base",
    "origin/main",
  ]);
});

void test("package changes add tooling tests and scoped Turborepo tasks", () => {
  const steps = plan({
    kind: "packages",
    names: ["@maiaos/cli", "@maiaos/node"],
    reason: "cli",
  });
  const packages = steps.at(-2);
  assert.deepEqual(steps.map(({ name }) => name).slice(3), [
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "growth budget",
  ]);
  assert.deepEqual(packages?.arguments.slice(-2), [
    "--filter=@maiaos/cli",
    "--filter=@maiaos/node",
  ]);
  assert.equal(packages?.environment, environment);
});

void test("root changes run every check without package filters", () => {
  const steps = plan({ kind: "all", reason: "turbo.json" });
  assert.deepEqual(steps[0]?.arguments, ["format:check"]);
  assert.deepEqual(steps.map(({ name }) => name).slice(3), [
    "tooling lint",
    "tooling typecheck",
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "growth budget",
  ]);
  assert.equal(
    steps.at(-2)?.arguments.some((argument) => argument.startsWith("--filter")),
    false,
  );
});

void test("parses the base and dry-run options", () => {
  assert.deepEqual(parseGateArguments([]), { dryRun: false });
  assert.deepEqual(parseGateArguments(["--base", "main", "--dry-run"]), {
    base: "main",
    dryRun: true,
  });
  [["--base"], ["--fast"], ["--base", "a", "b"]].forEach((arguments_) => {
    assert.throws(() => parseGateArguments(arguments_), /Usage/u);
  });
});
