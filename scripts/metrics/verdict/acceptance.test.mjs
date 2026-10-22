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

import { parseAcceptances, readAcceptances } from "./acceptance.mjs";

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
