import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import { runCommand, runIsolatedGit } from "../lib/process.mjs";

import { checkStagedFiles, formatFix } from "./pre-commit.mjs";

const identity = {
  ["GIT_AUTHOR_EMAIL"]: "tooling-test@example.invalid",
  ["GIT_AUTHOR_NAME"]: "Maia tooling test",
  ["GIT_COMMITTER_EMAIL"]: "tooling-test@example.invalid",
  ["GIT_COMMITTER_NAME"]: "Maia tooling test",
};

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
    "pnpm exec prettier --write data.json, then git add -p data.json to stage the formatting without your unstaged hunks",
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

const goodSource = "export const value = 1;\n";
const badSource = "var value = 1;\nexport { value };\n";

/** A repository whose lint script and ESLint configuration cover `src/`. */
const createLintedRepository = () => {
  const root = createRepository();
  put(
    root,
    "package.json",
    '{ "name": "fixture", "private": true, "scripts": { "lint": "eslint src" } }\n',
  );
  put(
    root,
    "eslint.config.mjs",
    'export default [{ files: ["**/*.js"], rules: { "no-var": "error" } }];\n',
  );
  return root;
};

/** ESLint's report on the index, "" when it passes. @param {string} root */
const eslintOutput = async (root) => {
  const outcome = await checkStagedFiles(root);
  const lint = outcome.steps.find(({ name }) => name === "ESLint");
  return (lint?.problems ?? []).join("\n");
};

void test("ESLint lints what is staged, through its cache", async (context) => {
  const root = createLintedRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  put(root, "src/a.js", badSource);
  stage(root, ["src/a.js"]);
  assert.match(await eslintOutput(root), /no-var/u);

  put(root, "src/a.js", goodSource);
  stage(root, ["src/a.js"]);
  assert.equal(await eslintOutput(root), "");
  assert.equal(await eslintOutput(root), "");
  assert.equal(readdirSync(join(root, ".cache", "eslint")).length, 1);

  put(root, "src/a.js", badSource);
  assert.equal(await eslintOutput(root), "", "unstaged change ignored");
  stage(root, ["src/a.js"]);
  put(root, "src/a.js", goodSource);
  assert.match(
    await eslintOutput(root),
    /no-var/u,
    "partially staged file linted from the index",
  );
});

/** @param {string} root @param {string} message */
const commitStaged = (root, message) => {
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--no-verify", "--message", message],
    cwd: root,
    environment: identity,
  });
};

/**
 * Leaves a merge of `feature` into the default branch stopped on a
 * conflict in notes.md; `feature` also brings an unformatted file.
 * @param {string} root
 */
const startConflictedMerge = (root) => {
  put(root, "notes.md", "# Notes\n\nBase.\n");
  stage(root, ["package.json", "notes.md", "scripts"]);
  commitStaged(root, "base");
  runIsolatedGit({
    arguments: ["switch", "--quiet", "-c", "feature"],
    cwd: root,
  });
  put(root, "notes.md", "# Notes\n\nFeature.\n");
  put(root, "incoming.json", '{"unformatted":true}\n');
  stage(root, ["notes.md", "incoming.json"]);
  commitStaged(root, "feature");
  runIsolatedGit({ arguments: ["switch", "--quiet", "-"], cwd: root });
  put(root, "notes.md", "# Notes\n\nMain.\n");
  stage(root, ["notes.md"]);
  commitStaged(root, "main");
  runCommand({
    arguments: ["merge", "--quiet", "--no-edit", "feature"],
    command: "git",
    cwd: root,
    environment: identity,
    isolatedGit: true,
  });
};

void test("a merge checks the files that differ from both parents", async (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  startConflictedMerge(root);
  put(root, "notes.md", "# Notes\n\nBoth.\n");
  stage(root, ["notes.md"]);
  const outcome = await checkStagedFiles(root);
  assert.deepEqual(failures(outcome), []);
  assert.equal(outcome.summary, "1 staged file(s) passed");
});

void test("a formatting fix keeps unstaged hunks out of the commit", () => {
  assert.equal(
    formatFix(["a.ts", "it's.md"], new Set(["it's.md"])),
    String.raw`pnpm exec prettier --write a.ts && git add a.ts; pnpm exec prettier --write 'it'\''s.md', then git add -p 'it'\''s.md' to stage the formatting without your unstaged hunks`,
  );
});
