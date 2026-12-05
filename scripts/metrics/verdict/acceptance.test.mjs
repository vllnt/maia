import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  commitVerbatim,
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  parseAcceptances,
  readAcceptances,
  readOwnAcceptances,
} from "./acceptance.mjs";

void test("parses accepted metric keys with their reasons", () => {
  const accepted = parseAcceptances(
    [
      "cli.standalone.bytes The hold command adds 2 KiB (S20)",
      "  dependencies.production[@maiaos/cli]   Owner-approved dependency  ",
      "client.web.js.bytes",
      "not-a-metric reason",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    [...accepted],
    [
      ["cli.standalone.bytes", "The hold command adds 2 KiB (S20)"],
      ["dependencies.production[@maiaos/cli]", "Owner-approved dependency"],
    ],
  );
});

/** @param {string} root @param {ReadonlyArray<string>} message */
const commit = (root, message) => {
  runIsolatedGit({
    arguments: [
      "commit",
      "--allow-empty",
      "--quiet",
      ...message.flatMap((part) => ["-m", part]),
    ],
    cwd: root,
  });
  return runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim();
};

void test("reads the trailers of the commits after the base", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-acceptance-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  commit(root, [
    "feat: before the base",
    "Metrics-Accepted: lint.baseline.findings too old",
  ]);
  const base = commit(root, ["chore: base"]);
  commit(root, [
    "feat(cli): grow the bundle",
    "Metrics-Accepted: cli.standalone.bytes The hold command (S20)",
  ]);
  commit(root, ["fix: unrelated"]);
  assert.deepEqual(
    [...readAcceptances(root, base)],
    [["cli.standalone.bytes", "The hold command (S20)"]],
  );
  assert.deepEqual([...readAcceptances(root, "f".repeat(40))], []);
});

void test("reads the trailer paragraphs a squash merge moved into the message body", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-squash-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const base = commit(root, ["chore: base"]);
  commit(root, [
    "feat(cli): squashed pull request (#1)",
    "* feat(cli): grow the bundle",
    "Metrics-Accepted: cli.standalone.bytes The hold command (S20)\nMetrics-Accepted: client.web.js.bytes A reason that wraps\n  onto a second line",
    "* docs: a later commit",
    "Quoting Metrics-Accepted: client.css.bytes mid-line accepts nothing,\nMetrics-Accepted: site.html.bytes nor at the start of a prose line.",
  ]);
  commitVerbatim(
    root,
    "fix(cli): one commit (#2)\n\nMetrics-Accepted: cli.startup.ms No final newline",
  );
  assert.deepEqual(
    [...readAcceptances(root, base)],
    [
      ["cli.startup.ms", "No final newline"],
      ["cli.standalone.bytes", "The hold command (S20)"],
      ["client.web.js.bytes", "A reason that wraps onto a second line"],
    ],
  );
});

/**
 * main: base, then a trailer commit after the branch point; branch: its own
 * trailer commit; HEAD is the merge of both (a pull request's merge commit).
 * @param {string} root
 */
const mergeDivergentHistory = (root) => {
  initializeFixtureRepository(root);
  commit(root, [
    "feat: shared history",
    "Metrics-Accepted: lint.baseline.findings shared",
  ]);
  runIsolatedGit({ arguments: ["switch", "-c", "change"], cwd: root });
  commit(root, [
    "feat(cli): the change",
    "Metrics-Accepted: cli.standalone.bytes The change grows the bundle",
  ]);
  runIsolatedGit({ arguments: ["switch", "-"], cwd: root });
  commit(root, [
    "feat(cli): another change landed on main",
    "Metrics-Accepted: client.web.js.bytes Someone else's growth",
  ]);
  runIsolatedGit({
    arguments: ["merge", "--no-ff", "--quiet", "-m", "merge", "change"],
    cwd: root,
  });
};

void test("counts the trailers of a change's own commits, not those landed on the base", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-divergent-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  mergeDivergentHistory(root);
  assert.deepEqual(
    [...readOwnAcceptances(root, "HEAD^1")],
    [["cli.standalone.bytes", "The change grows the bundle"]],
  );
});

void test("refuses to attribute trailers in a shallow checkout", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-source-"));
  const shallow = mkdtempSync(join(tmpdir(), "maia-metrics-shallow-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
    rmSync(shallow, { force: true, recursive: true });
  });
  mergeDivergentHistory(root);
  // The shallow window ends below the branch point, which hides what the
  // base and the change share.
  runIsolatedGit({
    arguments: ["clone", "--quiet", "--depth", "2", `file://${root}`, shallow],
    cwd: root,
  });
  assert.throws(() => readOwnAcceptances(shallow, "HEAD^1"), /shallow/u);
});

void test("a push counts the pushed commit's trailers alone", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-squash-only-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  commit(root, [
    "feat: an earlier squash (#1)",
    "Metrics-Accepted: cli.standalone.bytes Landed before",
  ]);
  commit(root, [
    "feat: the pushed squash (#2)",
    "Metrics-Accepted: package.pack.bytes[@maiaos/cli] Landed now",
  ]);
  assert.deepEqual(
    [...readOwnAcceptances(root, "HEAD^")],
    [["package.pack.bytes[@maiaos/cli]", "Landed now"]],
  );
});

void test("counts the Metrics-Accepted lines in the last paragraph of the pull request description", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-description-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const base = commit(root, ["chore: base"]);
  commit(root, ["feat(cli): grow the bundle"]);
  const accepted = [["cli.standalone.bytes", "The hold command (S20)"]];
  const description =
    "Grows the CLI.\n\nMetrics-Accepted: cli.standalone.bytes The hold command (S20)";
  assert.deepEqual([...readOwnAcceptances(root, base)], []);
  assert.deepEqual([...readOwnAcceptances(root, base, description)], accepted);
  assert.deepEqual(
    [...readAcceptances(root, "f".repeat(40), description)],
    accepted,
  );
  // The merge queue keeps trailers in the last paragraph alone.
  assert.deepEqual(
    [
      ...readOwnAcceptances(
        root,
        base,
        "Metrics-Accepted: cli.standalone.bytes Too early\n\nThe end.",
      ),
    ],
    [],
  );
});
