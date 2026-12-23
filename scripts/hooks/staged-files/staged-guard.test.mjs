import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import { stagedPaths } from "./staged-files.mjs";
import {
  checkStagedGuard,
  findSecrets,
  headerPath,
  maximumStagedFileBytes,
  parseAddedLines,
  unquotePath,
} from "./staged-guard.mjs";

/** Token-shaped fixtures, built at runtime so this file holds none. */
const fixtures = {
  aws: `AKIA${"A".repeat(16)}`,
  github: `ghp_${"a".repeat(36)}`,
  privateKey: ["-----BEGIN", "OPENSSH PRIVATE", "KEY-----"].join(" "),
};

const createRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-staged-guard-"));
  initializeFixtureRepository(root);
  return root;
};

/** @param {string} root @param {string} path @param {string | Buffer} content */
const stage = (root, path, content) => {
  writeFileSync(join(root, path), content);
  runIsolatedGit({ arguments: ["add", path], cwd: root });
};

void test("parses added lines with their file and line number", () => {
  const diff = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,0 +2,2 @@",
    "+const first = 1;",
    "+const second = 2;",
    "diff --git a/gone.ts b/gone.ts",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-removed",
  ].join("\n");
  assert.deepEqual(parseAddedLines(diff), [
    { line: 2, path: "a.ts", text: "const first = 1;" },
    { line: 3, path: "a.ts", text: "const second = 2;" },
  ]);
});

void test("flags token-shaped secrets and leaves ordinary text alone", () => {
  const lines = [
    { line: 1, path: "a.env", text: `TOKEN=${fixtures.github}` },
    { line: 2, path: "b.pem", text: fixtures.privateKey },
    { line: 3, path: "c.ts", text: `const key = "${fixtures.aws}";` },
    { line: 4, path: "d.ts", text: 'const prefix = "ghp_";' },
    { line: 5, path: "e.md", text: "Set GITHUB_TOKEN in your environment." },
    { line: 6, path: "f.ts", text: "const label = 'sk-proj-short';" },
  ];
  assert.deepEqual(findSecrets(lines), [
    "a.env:1 adds what looks like a GitHub token",
    "b.pem:2 adds what looks like a private key",
    "c.ts:3 adds what looks like an AWS access key",
  ]);
});

/** @param {string} root */
const commitStaged = (root) => {
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--message", "fixture", "--no-verify"],
    cwd: root,
    environment: {
      ["GIT_AUTHOR_EMAIL"]: "tooling-test@example.invalid",
      ["GIT_AUTHOR_NAME"]: "Maia tooling test",
      ["GIT_COMMITTER_EMAIL"]: "tooling-test@example.invalid",
      ["GIT_COMMITTER_NAME"]: "Maia tooling test",
    },
  });
};

void test("leaves a committed fixture alone when its file changes", (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const fixture = `export const token = "${fixtures.github}";\n`;
  stage(root, "fixture.test.mjs", fixture);
  commitStaged(root);
  stage(root, "fixture.test.mjs", `${fixture}export const other = 1;\n`);
  stage(root, "notes.md", "Plain notes.\n");
  assert.deepEqual(checkStagedGuard({ paths: stagedPaths(root), root }), {
    problems: [],
  });
});

void test("guards added secrets and files over 1 MiB except the lockfile", (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  stage(root, "config.ts", `export const key = "${fixtures.aws}";\n`);
  stage(root, "large.bin", Buffer.alloc(maximumStagedFileBytes + 1));
  stage(root, "pnpm-lock.yaml", "x".repeat(maximumStagedFileBytes + 1));
  const result = checkStagedGuard({ paths: stagedPaths(root), root });
  assert.deepEqual(result.problems, [
    "large.bin is 1.0 MiB; keep files over 1 MiB (build output, recordings, archives) out of Git",
    "config.ts:1 adds what looks like an AWS access key",
  ]);
  assert.match(result.fix ?? "", /git restore --staged/u);
});

void test("a line that starts with ++ stays content of its file", () => {
  const diff = [
    "diff --git a/notes.md b/notes.md",
    "--- a/notes.md",
    "+++ b/notes.md",
    "@@ -0,0 +1,2 @@",
    "+++ b/elsewhere",
    `+TOKEN=${fixtures.github}`,
  ].join("\n");
  assert.deepEqual(
    parseAddedLines(diff).map(({ line, path }) => [path, line]),
    [
      ["notes.md", 1],
      ["notes.md", 2],
    ],
  );
  assert.throws(
    () => parseAddedLines("diff --git x y\n@@ -0,0 +1 @@\n+orphan"),
    /Could not tell which file/u,
  );
});

void test("reads a diff of many added lines in linear time", () => {
  const count = 60_000;
  const diff = [
    "diff --git a/big.json b/big.json",
    "+++ b/big.json",
    `@@ -0,0 +1,${String(count)} @@`,
    ...Array.from({ length: count }, (_, index) => `+line ${String(index)}`),
  ].join("\n");
  const started = performance.now();
  const lines = parseAddedLines(diff);
  assert.equal(lines.length, count);
  assert.equal(lines.at(-1)?.line, count);
  assert.ok(performance.now() - started < 2000, "parsing took over 2 s");
});

void test("reads header paths with spaces, quotes and escapes", () => {
  assert.equal(unquotePath("plain/path.ts"), "plain/path.ts");
  assert.equal(unquotePath(String.raw`"caf\303\251 \"x\".md"`), 'café "x".md');
  assert.equal(unquotePath(String.raw`"tab\there"`), "tab\there");
  assert.equal(headerPath("+++ b/src/a.ts"), "src/a.ts");
  assert.equal(headerPath("+++ b/my file.txt\t"), "my file.txt");
  assert.equal(headerPath(String.raw`+++ "b/q\"t.txt"`), 'q"t.txt');
  assert.equal(headerPath("+++ /dev/null"), "");
});

void test("scans files whose names Git pads or quotes", (context) => {
  const root = createRepository();
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  stage(root, "my file.txt", `TOKEN=${fixtures.aws}\n`);
  stage(root, 'q"t.txt', `TOKEN=${fixtures.github}\n`);
  assert.deepEqual(
    checkStagedGuard({ paths: stagedPaths(root), root }).problems,
    [
      "my file.txt:1 adds what looks like an AWS access key",
      'q"t.txt:1 adds what looks like a GitHub token',
    ],
  );
});

void test("user diff prefixes cannot hide a staged secret", (context) => {
  [
    ["diff.noprefix", "true"],
    ["diff.mnemonicPrefix", "true"],
  ].forEach(([key = "", value = ""]) => {
    const root = createRepository();
    context.after(() => {
      rmSync(root, { force: true, recursive: true });
    });
    runIsolatedGit({ arguments: ["config", key, value], cwd: root });
    stage(root, "config.ts", `export const key = "${fixtures.aws}";\n`);
    assert.deepEqual(
      checkStagedGuard({ paths: stagedPaths(root), root }).problems,
      ["config.ts:1 adds what looks like an AWS access key"],
      key,
    );
  });
});
