import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import { checkStagedFiles } from "./pre-commit.mjs";

/** The hook runs Git with the user's configuration; keep it out of fixtures. */
Object.assign(
  process.env,
  Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
);

const token = `ghp_${"a".repeat(36)}`;

/** @param {string} root @param {string} path @param {string} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

/** @param {string} root @param {ReadonlyArray<string>} paths */
const stage = (root, paths) => {
  runIsolatedGit({ arguments: ["add", "--", ...paths], cwd: root });
};

/** A repository with a package that CI does not lint and an empty baseline. */
const createRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-pre-commit-"));
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  put(root, "package.json", '{ "name": "fixture", "private": true }\n');
  put(
    root,
    "scripts/quality/lint-policy-baseline.json",
    '{ "findings": [] }\n',
  );
  return root;
};

/** @param {Readonly<{ steps: ReadonlyArray<import("./hook.mjs").StepResult> }>} outcome */
const failures = ({ steps }) =>
  steps
    .filter(({ problems }) => problems.length > 0)
    .map(({ fix, name, problems }) => ({ fix, name, problems }));

void test("passes a clean commit and has nothing to check without one", async (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  assert.deepEqual(await checkStagedFiles(root), {
    steps: [],
    summary: "nothing staged",
  });
  put(root, "notes.md", "# Notes\n\nPlain English notes.\n");
  put(root, "data.json", '{ "a": 1 }\n');
  stage(root, ["notes.md", "data.json"]);
  const outcome = await checkStagedFiles(root);
  assert.deepEqual(failures(outcome), []);
  assert.equal(outcome.summary, "2 staged file(s) passed");
  assert.deepEqual(
    outcome.steps.map(({ name }) => name),
    ["Staged content guard", "Lint policy", "Prettier", "ESLint"],
  );
});

void test("reports every failing check of a commit at once", async (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  put(root, "data.json", '{"a":1}\n');
  put(root, "secret.txt", `TOKEN=${token}\n`);
  stage(root, ["data.json", "secret.txt"]);
  put(root, "data.json", '{ "a": 1 }\n');
  const found = failures(await checkStagedFiles(root));
  assert.deepEqual(
    found.map(({ name, problems }) => [name, problems]),
    [
      [
        "Staged content guard",
        ["secret.txt:1 adds what looks like a GitHub token"],
      ],
      ["Prettier", ["data.json"]],
    ],
  );
  assert.equal(
    found[1]?.fix,
    "pnpm exec prettier --write data.json && git add data.json",
  );
});

void test("skips ESLint, with a note, where workspace dependencies are unbuilt", async (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  put(
    root,
    "pkgs/a/package.json",
    '{ "dependencies": { "b": "workspace:*" }, "name": "a", "scripts": { "lint": "eslint src" } }\n',
  );
  put(root, "pkgs/b/package.json", '{ "name": "b" }\n');
  mkdirSync(join(root, "pkgs/a/node_modules"));
  symlinkSync(join(root, "pkgs/b"), join(root, "pkgs/a/node_modules/b"));
  put(root, "pkgs/a/src/index.ts", "export const value = 1;\n");
  stage(root, ["pkgs/a/src/index.ts"]);
  const outcome = await checkStagedFiles(root);
  const lint = outcome.steps.at(-1);
  assert.deepEqual(lint?.problems, []);
  assert.deepEqual(lint?.notes, [
    "skipped 1 file(s) in pkgs/a: build b first (pnpm build); pre-push and CI lint them",
  ]);
});
