import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  findBaselineArtifact,
  mergeSnapshot,
  readSnapshot,
  recordSnapshot,
  snapshotPath,
} from "./history.mjs";

/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */

/**
 * @param {Readonly<{ dirty?: boolean; measurements: Snapshot["measurements"]; node?: string; suites: Snapshot["suites"] }>} input
 * @returns {Snapshot}
 */
const snapshot = ({
  dirty = false,
  measurements,
  node = "v24.22.1",
  suites,
}) => ({
  createdAt: "2026-10-02T00:00:00.000Z",
  environment: {
    arch: "arm64",
    ci: false,
    cpuCount: 12,
    cpuModel: "m",
    loadAverage: [1, 1, 1],
    memoryBytes: 1,
    node,
    platform: "darwin",
  },
  measurements,
  schema: "maia.metrics/v1",
  source: { dirty, revision: "c".repeat(40) },
  suites,
});

const size = snapshot({
  measurements: [
    { metric: "cli.standalone.bytes", value: 1 },
    { metric: "cli.start.help.ms", samples: [60], value: 60 },
  ],
  suites: ["size", "startup"],
});
const startup = snapshot({
  measurements: [{ metric: "cli.start.help.ms", samples: [70], value: 70 }],
  suites: ["startup"],
});

void test("names snapshots by revision and dirty state", () => {
  assert.equal(
    snapshotPath("/r", size),
    `/r/.artifacts/metrics/${"c".repeat(40)}.json`,
  );
  assert.equal(
    snapshotPath("/r", snapshot({ dirty: true, measurements: [], suites: [] })),
    `/r/.artifacts/metrics/${"c".repeat(40)}-dirty.json`,
  );
});

void test("folds a later run of other suites into the snapshot of the same revision", () => {
  const merged = mergeSnapshot(size, startup);
  assert.deepEqual(merged.suites, ["size", "startup"]);
  assert.deepEqual(merged.measurements, [
    { metric: "cli.standalone.bytes", value: 1 },
    { metric: "cli.start.help.ms", samples: [70], value: 70 },
  ]);
  assert.equal(mergeSnapshot(undefined, startup), startup);
  const otherNode = snapshot({ ...startup, node: "v25.0.0" });
  assert.equal(mergeSnapshot(size, otherNode), otherNode);
});

void test("records, merges and reads snapshots on disk", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-history-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  recordSnapshot(root, size);
  recordSnapshot(root, startup);
  assert.deepEqual(readSnapshot(snapshotPath(root, size)).measurements, [
    { metric: "cli.standalone.bytes", value: 1 },
    { metric: "cli.start.help.ms", samples: [70], value: 70 },
  ]);
});

const sha = (/** @type {string} */ digit) => digit.repeat(40);

/**
 * An artifacts API entry; the run ID is ten times the artifact ID.
 * @param {Readonly<{ branch?: string; createdAt: string; expired?: boolean; headSha: string; id: number }>} input
 */
const artifact = ({
  branch = "main",
  createdAt,
  expired = false,
  headSha,
  id,
}) => ({
  ["created_at"]: createdAt,
  expired,
  id,
  name: "maia-metrics-baseline",
  ["workflow_run"]: {
    ["head_branch"]: branch,
    ["head_sha"]: headSha,
    id: id * 10,
  },
});

const environment = {
  ["GITHUB_REF_NAME"]: "main",
  ["GITHUB_REPOSITORY"]: "maiaos/maiaos",
  ["GITHUB_SHA"]: sha("f"),
  ["GITHUB_TOKEN"]: "token",
};

/** Expired, other-branch, unrelated and current-commit artifacts around two usable ones. */
const listing = {
  artifacts: [
    { createdAt: "2026-10-01T10:00:00Z", headSha: sha("a"), id: 1 },
    { createdAt: "2026-10-02T10:00:00Z", headSha: sha("b"), id: 2 },
    {
      createdAt: "2026-10-02T11:00:00Z",
      expired: true,
      headSha: sha("c"),
      id: 3,
    },
    {
      branch: "feature",
      createdAt: "2026-10-02T12:00:00Z",
      headSha: sha("d"),
      id: 4,
    },
    { createdAt: "2026-10-02T13:00:00Z", headSha: sha("e"), id: 5 },
    { createdAt: "2026-10-02T14:00:00Z", headSha: sha("f"), id: 6 },
  ].map((entry) => artifact(entry)),
};

void test("finds the newest baseline artifact of an ancestor on this branch", async () => {
  /** @type {Array<string>} */
  const urls = [];
  const baseline = await findBaselineArtifact({
    environment,
    fetchJson: (url) => {
      urls.push(url.toString());
      return Promise.resolve(listing);
    },
    // e is not an ancestor of HEAD (a force push dropped it).
    isAncestor: (candidate) => candidate !== sha("e"),
  });
  assert.deepEqual(baseline, { runId: "20", sha: sha("b") });
  assert.deepEqual(urls, [
    "https://api.github.com/repos/maiaos/maiaos/actions/artifacts?name=maia-metrics-baseline&per_page=100",
  ]);
});

void test("tells no baseline apart from a lookup that failed", async () => {
  const empty = await findBaselineArtifact({
    environment,
    fetchJson: () => Promise.resolve({ artifacts: [] }),
    isAncestor: () => true,
  });
  assert.deepEqual(empty, {
    reason: "no maia-metrics-baseline artifact for an ancestor of HEAD",
    status: "none",
  });
  const failing = await findBaselineArtifact({
    environment,
    fetchJson: () => Promise.reject(new Error("HTTP 403")),
    isAncestor: () => true,
  });
  assert.deepEqual(failing, {
    reason: "the GitHub API failed: HTTP 403",
    status: "error",
  });
  const outside = await findBaselineArtifact({
    environment: {},
    fetchJson: () => Promise.reject(new Error("never called")),
    isAncestor: () => true,
  });
  assert.equal("status" in outside ? outside.status : "", "error");
});
