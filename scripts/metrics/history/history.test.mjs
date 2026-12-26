import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  baseCacheDirectory,
  baseCacheKey,
  baseCachePath,
  baselineAccepts,
  findBaselineArtifact,
  isParentCommit,
  measuredInputsUnchanged,
  mergeSnapshot,
  readCachedBase,
  readSnapshot,
  recordSnapshot,
  snapshotPath,
  writeCachedBase,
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
 * @param {Readonly<{ branch?: string; createdAt: string; expired?: boolean; headRepositoryId?: number; headSha: string; id: number }>} input
 */
const artifact = ({
  branch = "main",
  createdAt,
  expired = false,
  headRepositoryId = 7,
  headSha,
  id,
}) => ({
  ["created_at"]: createdAt,
  expired,
  id,
  name: "maia-metrics-baseline",
  ["workflow_run"]: {
    ["head_branch"]: branch,
    ["head_repository_id"]: headRepositoryId,
    ["head_sha"]: headSha,
    id: id * 10,
    ["repository_id"]: 7,
  },
});

const environment = {
  ["GITHUB_REF_NAME"]: "main",
  ["GITHUB_REPOSITORY"]: "vllnt/maia",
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

/** @typedef {{ artifacts: ReadonlyArray<{ workflow_run: { head_sha: string; id: number } }> }} Listing */

/**
 * Answers the artifacts listing and, per run, a successful CI push run of the
 * artifact's commit unless `runs` overrides it.
 * @param {unknown} artifacts
 * @param {Readonly<Record<string, Readonly<Record<string, unknown>>>>} [runs]
 * @param {Array<string>} [urls]
 */
const github =
  (artifacts, runs = {}, urls = []) =>
  (/** @type {URL} */ url) => {
    urls.push(url.toString());
    const run = /\/actions\/runs\/(\d+)$/u.exec(url.pathname)?.[1];
    if (run === undefined) return Promise.resolve(artifacts);
    const listed = /** @type {Listing} */ (artifacts).artifacts.find(
      (entry) => String(entry.workflow_run.id) === run,
    );
    return Promise.resolve({
      conclusion: "success",
      event: "push",
      ["head_branch"]: "main",
      ["head_repository"]: { id: 7 },
      ["head_sha"]: listed?.workflow_run.head_sha,
      path: ".github/workflows/ci.yml",
      repository: { id: 7 },
      status: "completed",
      ...runs[run],
    });
  };

void test("finds the newest baseline artifact of an ancestor on this branch", async () => {
  /** @type {Array<string>} */
  const urls = [];
  const baseline = await findBaselineArtifact({
    environment,
    fetchJson: github(listing, {}, urls),
    // e is not an ancestor of HEAD (a force push dropped it).
    isAncestor: (candidate) => candidate !== sha("e"),
  });
  assert.deepEqual(baseline, { runId: "20", sha: sha("b") });
  assert.deepEqual(urls, [
    "https://api.github.com/repos/vllnt/maia/actions/artifacts?name=maia-metrics-baseline&per_page=100",
    "https://api.github.com/repos/vllnt/maia/actions/runs/20",
  ]);
});

void test("tells no baseline apart from a lookup that failed", async () => {
  const empty = await findBaselineArtifact({
    environment,
    fetchJson: () => Promise.resolve({ artifacts: [] }),
    isAncestor: () => true,
  });
  assert.deepEqual(empty, {
    reason: "no trusted maia-metrics-baseline artifact for an ancestor of HEAD",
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

void test("a pull request takes its baseline from the base branch", async () => {
  const baseline = await findBaselineArtifact({
    environment: {
      ...environment,
      ["GITHUB_BASE_REF"]: "main",
      ["GITHUB_REF_NAME"]: "123/merge",
    },
    fetchJson: github(listing),
    isAncestor: () => true,
  });
  assert.deepEqual(baseline, { runId: "50", sha: sha("e") });
});

void test("a baseline too old for the checkout counts as none", async () => {
  // Every artifact's commit is missing from the shallow checkout.
  const stale = await findBaselineArtifact({
    environment,
    fetchJson: () => Promise.resolve(listing),
    isAncestor: () => false,
  });
  assert.equal("status" in stale ? stale.status : "", "none");
});

void test("ignores a baseline artifact from a run of a fork", async () => {
  const forked = await findBaselineArtifact({
    environment,
    fetchJson: () =>
      Promise.resolve({
        artifacts: [
          artifact({
            createdAt: "2026-10-02T10:00:00Z",
            headRepositoryId: 99,
            headSha: sha("a"),
            id: 1,
          }),
        ],
      }),
    isAncestor: () => true,
  });
  assert.equal("status" in forked ? forked.status : "", "none");
});

void test("skips a baseline whose run was no successful CI push to the branch", async () => {
  // Newest to oldest: b (run 20) fails each case, a (run 10) passes.
  const failed = { conclusion: "failure" };
  /** @type {ReadonlyArray<Readonly<Record<string, unknown>>>} */
  const untrusted = [
    failed,
    { conclusion: "cancelled" },
    { event: "pull_request" },
    { event: "workflow_dispatch" },
    { ["head_branch"]: "feature" },
    { ["head_sha"]: sha("9") },
    { path: ".github/workflows/other.yml" },
    { path: ".github/workflows/ci.yml-spoof.yml" },
    { ["head_repository"]: { id: 99 } },
    { status: "in_progress" },
  ];
  const results = await Promise.all(
    untrusted.map((run) =>
      findBaselineArtifact({
        environment,
        fetchJson: github(listing, { ["20"]: run }),
        isAncestor: (candidate) => candidate !== sha("e"),
      }),
    ),
  );
  results.forEach((baseline) => {
    assert.deepEqual(baseline, { runId: "10", sha: sha("a") });
  });
});

void test("a run lookup that fails is a failed lookup, not a baseline", async () => {
  const baseline = await findBaselineArtifact({
    environment,
    fetchJson: (url) =>
      url.pathname.includes("/actions/runs/")
        ? Promise.reject(new Error("HTTP 404"))
        : Promise.resolve(listing),
    isAncestor: () => true,
  });
  assert.deepEqual(baseline, {
    reason: "the GitHub API failed: HTTP 404",
    status: "error",
  });
});

/** @param {string} root @param {string} path */
const commitPath = (root, path) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), path);
  runIsolatedGit({ arguments: ["add", path], cwd: root });
  runIsolatedGit({ arguments: ["commit", "--quiet", "-m", path], cwd: root });
  return runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim();
};

/** @param {import("node:test").TestContext} context @param {string} prefix */
const fixtureRoot = (context, prefix) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  return root;
};

void test("a baseline describes the base tip while no path a metric reads changed since", (context) => {
  const root = fixtureRoot(context, "maia-metrics-inputs-");
  const baseline = commitPath(root, "apps/cli/a.ts");
  commitPath(root, "docs/b.md");
  commitPath(root, "CONTRIBUTING.md");
  // HEAD stands for the merge commit; its first parent is the base tip.
  commitPath(root, "apps/client/c.ts");
  assert.equal(measuredInputsUnchanged(root)(baseline), true);
});

void test("a change a metric reads makes the baseline stale, whichever package or file", (context) => {
  [
    "apps/cli/a.ts",
    "apps/cli/README.md",
    "apps/client/c.ts",
    "services/node/src/d.ts",
    "packages/sdk/e.ts",
    "package.json",
    "pnpm-lock.yaml",
    "scripts/metrics/collect/suites/size.mjs",
    "scripts/quality/lint-policy-baseline.json",
    ".github/workflows/ci.yml",
    "tools/new-package/f.ts",
  ].forEach((path) => {
    const root = fixtureRoot(context, "maia-metrics-stale-");
    const baseline = commitPath(root, "docs/a.md");
    commitPath(root, path);
    commitPath(root, "docs/b.md");
    assert.equal(measuredInputsUnchanged(root)(baseline), false, path);
  });
});

/** The artifacts of the fixture commits, newest last, each from its own run. @param {ReadonlyArray<string>} commits */
const baselinesOf = (commits) => ({
  artifacts: commits.map((headSha, index) =>
    artifact({
      createdAt: `2026-10-02T1${String(index)}:00:00Z`,
      headSha,
      id: index + 1,
    }),
  ),
});

const pullRequestBranches = {
  ["GITHUB_BASE_REF"]: "main",
  ["GITHUB_REF_NAME"]: "7/merge",
};

/** @param {string} root @param {string} head @param {Readonly<Record<string, string>>} [extra] */
const lookup = (root, head, extra = pullRequestBranches) => {
  const variables = { ...environment, ...extra, ["GITHUB_SHA"]: head };
  return {
    environment: variables,
    isAncestor: baselineAccepts(root, variables),
  };
};

void test("a pull request takes the newest baseline that still describes the base tip", async (context) => {
  const root = fixtureRoot(context, "maia-metrics-choice-");
  const older = commitPath(root, "apps/cli/a.ts");
  const newer = commitPath(root, "packages/sdk/b.ts");
  commitPath(root, "docs/c.md");
  const head = commitPath(root, "apps/client/d.ts");
  const listing = baselinesOf([older, newer]);
  const baseline = await findBaselineArtifact({
    ...lookup(root, head),
    fetchJson: github(listing),
  });
  assert.deepEqual(baseline, { runId: "20", sha: newer });
});

void test("a pull request whose base tip moved past every baseline has none and measures the base", async (context) => {
  const root = fixtureRoot(context, "maia-metrics-moved-");
  const older = commitPath(root, "apps/cli/a.ts");
  const newer = commitPath(root, "packages/sdk/b.ts");
  // A change to the client after the newest baseline: the CLI inputs stay
  // the same, but the client's size metrics would not.
  commitPath(root, "apps/client/c.ts");
  const head = commitPath(root, "docs/d.md");
  const baseline = await findBaselineArtifact({
    ...lookup(root, head),
    fetchJson: github(baselinesOf([older, newer])),
  });
  assert.equal("status" in baseline ? baseline.status : "", "none");
});

void test("a push takes only the baseline of its parent commit", async (context) => {
  const root = fixtureRoot(context, "maia-metrics-parent-choice-");
  const grandparent = commitPath(root, "apps/cli/a.ts");
  const parent = commitPath(root, "docs/b.md");
  const head = commitPath(root, "apps/client/c.ts");
  const push = lookup(root, head, { ["GITHUB_REF_NAME"]: "main" });
  assert.deepEqual(
    await findBaselineArtifact({
      ...push,
      fetchJson: github(baselinesOf([grandparent, parent])),
    }),
    { runId: "20", sha: parent },
  );
  const lagging = await findBaselineArtifact({
    ...push,
    fetchJson: github(baselinesOf([grandparent])),
  });
  assert.equal("status" in lagging ? lagging.status : "", "none");
});

/** A merge group's environment on the queue branch `reference`. @param {string} reference */
const mergeGroup = (reference) => ({
  ["GITHUB_EVENT_NAME"]: "merge_group",
  ["GITHUB_REF_NAME"]: reference,
});

void test("a merge group takes the baseline of its parent from its base branch", async (context) => {
  const root = fixtureRoot(context, "maia-metrics-queue-");
  const grandparent = commitPath(root, "apps/cli/a.ts");
  const parent = commitPath(root, "docs/b.md");
  const head = commitPath(root, "apps/client/c.ts");
  const group = lookup(
    root,
    head,
    mergeGroup(`gh-readonly-queue/main/pr-1013-${sha("d")}`),
  );
  assert.deepEqual(
    await findBaselineArtifact({
      ...group,
      fetchJson: github(baselinesOf([grandparent, parent])),
    }),
    { runId: "20", sha: parent },
  );
  const lagging = await findBaselineArtifact({
    ...group,
    fetchJson: github(baselinesOf([grandparent])),
  });
  assert.equal("status" in lagging ? lagging.status : "", "none");
});

void test("a malformed queue branch names no base branch, so it measures its parent", async (context) => {
  const root = fixtureRoot(context, "maia-metrics-queue-malformed-");
  const parent = commitPath(root, "docs/a.md");
  const head = commitPath(root, "apps/client/b.ts");
  const malformed = [
    mergeGroup("gh-readonly-queue/main/pr-7-abc"),
    mergeGroup("gh-readonly-queue/main"),
    mergeGroup(`gh-readonly-queue//pr-7-${sha("d")}`),
    mergeGroup(`gh-readonly-queue/main/pr--${sha("d")}`),
    // A push reads no base branch from its branch name.
    { ["GITHUB_REF_NAME"]: `gh-readonly-queue/main/pr-7-${sha("d")}` },
  ];
  const baselines = await Promise.all(
    malformed.map((extra) =>
      findBaselineArtifact({
        ...lookup(root, head, extra),
        fetchJson: github(baselinesOf([parent])),
      }),
    ),
  );
  assert.deepEqual(
    baselines.map((baseline) =>
      "status" in baseline ? baseline.status : baseline.sha,
    ),
    malformed.map(() => "none"),
  );
});

void test("a push counts its parent commit as the baseline and no older one", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-parent-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const grandparent = commitPath(root, "a.txt");
  const parent = commitPath(root, "b.txt");
  commitPath(root, "c.txt");
  assert.equal(isParentCommit(root)(parent), true);
  assert.equal(isParentCommit(root)(grandparent), false);
});

/**
 * A clean size and health snapshot of `commit` measured on this host.
 * @param {string} commit @returns {Snapshot}
 */
const hostBase = (commit) => {
  const base = snapshot({
    measurements: [{ metric: "cli.standalone.bytes", value: 1 }],
    suites: ["size", "health"],
  });
  return {
    ...base,
    environment: {
      ...base.environment,
      arch: arch(),
      node: process.version,
      platform: platform(),
    },
    source: { dirty: false, revision: commit },
  };
};

/** A fixture clone with a commit of `scripts/`, and its base cache key. @param {import("node:test").TestContext} context */
const cachedClone = (context) => {
  const root = fixtureRoot(context, "maia-metrics-cache-");
  commitPath(root, "pnpm-lock.yaml");
  const commit = commitPath(root, "scripts/collect.mjs");
  const key = baseCacheKey(root, commit, ["size", "health"]);
  const directory = baseCacheDirectory(root);
  assert.ok(key && directory !== undefined);
  return { commit, directory, key, root };
};

void test("every worktree of a clone reads the clean base another one cached", (context) => {
  const { commit, directory, key, root } = cachedClone(context);
  const sibling = join(root, "..", `${String(process.pid)}-sibling`);
  context.after(() => {
    rmSync(sibling, { force: true, recursive: true });
  });
  runIsolatedGit({
    arguments: ["worktree", "add", "--detach", "--quiet", sibling, commit],
    cwd: root,
  });
  assert.equal(readCachedBase(directory, key), undefined, "a miss first");
  assert.equal(writeCachedBase(directory, key, hostBase(commit)), true);
  const siblingKey = baseCacheKey(sibling, commit, ["size", "health"]);
  assert.deepEqual(siblingKey, key);
  assert.equal(baseCacheDirectory(sibling), directory);
  assert.deepEqual(readCachedBase(directory, key), hostBase(commit));
});

void test("the base cache keeps no dirty base and keys no checkout with changed scripts", (context) => {
  const { commit, directory, key, root } = cachedClone(context);
  const dirty = {
    ...hostBase(commit),
    source: { dirty: true, revision: commit },
  };
  assert.equal(writeCachedBase(directory, key, dirty), false);
  assert.equal(readCachedBase(directory, key), undefined);
  assert.equal(baseCacheKey(root, "HEAD", ["size"]), undefined);
  writeFileSync(join(root, "scripts/collect.mjs"), "changed");
  assert.equal(baseCacheKey(root, commit, ["size", "health"]), undefined);
});

/**
 * @typedef {{ key: Record<string, unknown>; schema: string; snapshot: Snapshot }} CacheEntry
 * @typedef {(entry: CacheEntry) => unknown} EntryChange
 */

/** A cached clean base and a reader of the entry planted in its place. @param {import("node:test").TestContext} context */
const plantedEntries = (context) => {
  const { commit, directory, key } = cachedClone(context);
  assert.equal(writeCachedBase(directory, key, hostBase(commit)), true);
  const path = baseCachePath(directory, key);
  const valid = readFileSync(path, "utf8");
  /** @param {EntryChange} change */
  const planted = (change) => {
    const entry = /** @type {CacheEntry} */ (JSON.parse(valid));
    writeFileSync(path, JSON.stringify(change(entry)));
    return readCachedBase(directory, key);
  };
  return { directory, key, path, planted, valid };
};

const other = "0".repeat(40);

/** @type {ReadonlyArray<EntryChange>} */
const untrusted = [
  (entry) => ({ ...entry, key: { ...entry.key, tooling: other } }),
  (entry) => ({ ...entry, schema: "maia.metrics-base-cache/v0" }),
  (entry) => ({ ...entry, snapshot: hostBase(other) }),
  ({ snapshot: base, ...entry }) => ({
    ...entry,
    snapshot: { ...base, environment: { ...base.environment, node: "v0" } },
  }),
  ({ snapshot: base, ...entry }) => ({
    ...entry,
    snapshot: { ...base, suites: ["size"] },
  }),
  ({ snapshot: base, ...entry }) => ({
    ...entry,
    snapshot: { ...base, extra: true },
  }),
];

void test("an entry that differs from the key's clean base in any field is a miss", (context) => {
  const { planted } = plantedEntries(context);
  assert.ok(
    planted((entry) => entry),
    "the entry as written is a hit",
  );
  untrusted.forEach((change, index) => {
    assert.equal(planted(change), undefined, `change ${String(index)}`);
  });
});

void test("a torn entry or a symbolic link in the base cache is a miss", (context) => {
  const { directory, key, path, valid } = plantedEntries(context);
  writeFileSync(path, valid.slice(0, 40));
  assert.equal(readCachedBase(directory, key), undefined, "a torn file");
  const elsewhere = join(directory, "elsewhere.json");
  writeFileSync(elsewhere, valid);
  rmSync(path);
  symlinkSync(elsewhere, path);
  assert.equal(readCachedBase(directory, key), undefined, "a symbolic link");
});

/**
 * An entry as the cache writes it: the key and snapshot with the SHA-256 of
 * the two as one JSON text, so a test can plant a well-formed one.
 * @param {Record<string, unknown>} key @param {Snapshot} base
 */
const sealedEntry = (key, base) => ({
  key,
  schema: "maia.metrics-base-cache/v2",
  sha256: createHash("sha256")
    .update(JSON.stringify({ key, snapshot: base }))
    .digest("hex"),
  snapshot: base,
});

void test("a cached value changed in valid JSON is a miss", (context) => {
  const { planted } = plantedEntries(context);
  const changed = planted(({ snapshot: base, ...entry }) => ({
    ...entry,
    snapshot: {
      ...base,
      measurements: [{ metric: "cli.standalone.bytes", value: 2 }],
    },
  }));
  assert.equal(changed, undefined);
});

/** @param {string} commit @param {Snapshot["measurements"]} measurements @returns {Snapshot} */
const baseWith = (commit, measurements) => ({
  ...hostBase(commit),
  measurements,
});

const transient = {
  metric: "package.pack.bytes",
  reason: "services/node: npm pack failed; run pnpm build, or pass --build",
  status: /** @type {const} */ ("unavailable"),
  subject: "@maiaos/node",
};

void test("the base cache neither keeps nor reads a base with an unavailable row other than an absent client bundle", (context) => {
  const { commit, directory, key } = cachedClone(context);
  const failed = baseWith(commit, [transient]);
  assert.equal(writeCachedBase(directory, key, failed), false, "write");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    baseCachePath(directory, key),
    JSON.stringify(sealedEntry(key, failed)),
  );
  assert.equal(readCachedBase(directory, key), undefined, "read");
  const absent = baseWith(commit, [
    { metric: "cli.standalone.bytes", value: 1 },
    {
      metric: "client.web.js.bytes",
      reason: "apps/client/dist/_expo/static/js is missing",
      status: "unavailable",
    },
  ]);
  assert.equal(writeCachedBase(directory, key, absent), true);
  assert.deepEqual(readCachedBase(directory, key), absent);
});

void test("the key names the npm and pnpm versions and the committed lockfile, and a changed lockfile has none", (context) => {
  const { commit, key, root } = cachedClone(context);
  assert.match(key.npm, /^\d+\.\d+\.\d+/u);
  assert.match(key.pnpm, /^\d+\.\d+\.\d+/u);
  assert.match(key.lock, /^[0-9a-f]{40}$/u);
  writeFileSync(join(root, "pnpm-lock.yaml"), "changed");
  assert.equal(baseCacheKey(root, commit, ["size", "health"]), undefined);
});

void test("a cache entry that cannot be published is a miss and leaves no partial file", (context) => {
  const { commit, directory, key } = cachedClone(context);
  mkdirSync(baseCachePath(directory, key), { recursive: true });
  assert.equal(writeCachedBase(directory, key, hostBase(commit)), false);
  assert.deepEqual(
    readdirSync(directory).filter((name) => name.endsWith(".partial")),
    [],
  );
});

void test("a cache root that is a file or cannot be entered is a miss, and the write never throws", (context) => {
  const { commit, directory, key } = cachedClone(context);
  writeFileSync(directory, "not a directory");
  assert.equal(writeCachedBase(directory, key, hostBase(commit)), false);
  assert.equal(readCachedBase(directory, key), undefined);
  rmSync(directory);
  mkdirSync(directory, { mode: 0o700 });
  chmodSync(directory, 0o000);
  try {
    if (process.getuid?.() !== 0) {
      assert.equal(writeCachedBase(directory, key, hostBase(commit)), false);
      assert.equal(readCachedBase(directory, key), undefined);
    }
  } finally {
    chmodSync(directory, 0o700);
  }
});

/**
 * A fixture npm first on PATH that prints `version`, or fails without one,
 * for the rest of the test.
 * @param {import("node:test").TestContext} context @param {string | undefined} version
 */
const fixtureNpm = (context, version) => {
  const bin = mkdtempSync(join(tmpdir(), "maia-metrics-npm-"));
  const saved = process.env.PATH;
  context.after(() => {
    process.env.PATH = saved;
    rmSync(bin, { force: true, recursive: true });
  });
  const body = version === undefined ? "exit 1" : `echo ${version}`;
  writeFileSync(join(bin, "npm"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "npm"), 0o755);
  process.env.PATH = `${bin}${delimiter}${saved ?? ""}`;
};

void test("the key follows the npm on PATH, and an npm that cannot report a version gives none", (context) => {
  const { commit, root } = cachedClone(context);
  /** @param {string} [version] */
  const keyWith = (version) => {
    fixtureNpm(context, version);
    return baseCacheKey(root, commit, ["size", "health"]);
  };
  const older = keyWith("11.19.1");
  const newer = keyWith("11.21.3");
  assert.equal(older?.npm, "11.19.1");
  assert.equal(newer?.npm, "11.21.3");
  assert.notDeepEqual(older, newer);
  assert.equal(keyWith(), undefined);
});
