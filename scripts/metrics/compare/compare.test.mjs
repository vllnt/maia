import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runIsolatedGit } from "../../lib/process.mjs";
import {
  baseCacheDirectory,
  baseCacheKey,
  readSnapshot,
  snapshotPath,
  writeCachedBase,
} from "../history/index.mjs";

import {
  assertSnapshotMatchesName,
  cachedSuites,
  comparisonSchemaVersion,
  reportComparison,
  selectRows,
  usage,
} from "./compare.mjs";

/** @typedef {import("./compare.mjs").Comparison} Comparison */

/** @param {string} digit @param {Comparison["head"]["measurements"]} measurements */
const snapshot = (digit, measurements) => ({
  createdAt: "2026-10-02T00:00:00.000Z",
  environment: {
    arch: "x64",
    ci: true,
    cpuCount: 4,
    cpuModel: "runner",
    loadAverage: [0, 0, 0],
    memoryBytes: 1,
    node: "v24.22.1",
    platform: "linux",
  },
  measurements,
  schema: /** @type {const} */ ("maia.metrics/v1"),
  source: { dirty: false, revision: digit.repeat(40) },
  suites: /** @type {const} */ (["size"]),
});

/** @param {"fail" | "unchanged"} verdict @returns {Comparison} */
const comparison = (verdict) => ({
  base: snapshot("a", [{ metric: "cli.standalone.bytes", value: 1 }]),
  head: snapshot("b", [{ metric: "cli.standalone.bytes", value: 2 }]),
  mode: "stored",
  rows: [
    {
      base: 1,
      delta: verdict === "fail" ? 1 : 0,
      head: verdict === "fail" ? 2 : 1,
      key: "cli.standalone.bytes",
      metric: "cli.standalone.bytes",
      verdict,
    },
  ],
});

/** @param {string} root */
const readStored = (root) => {
  const name = `compare-${"a".repeat(12)}-${"b".repeat(12)}.json`;
  /** @type {unknown} */
  const parsed = JSON.parse(
    readFileSync(join(root, ".artifacts/metrics", name), "utf8"),
  );
  return /** @type {{ mode: string; rows: ReadonlyArray<unknown>; schema: string }} */ (
    parsed
  );
};

void test("stores the comparison, writes the job summary and fails on a failing metric", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-compare-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const summary = join(root, "summary.md");
  writeFileSync(summary, "");
  // Without GITHUB_ACTIONS: the annotations would print, and a CI test run
  // would show them as real errors. report.test.mjs covers their text.
  const environment = { ["GITHUB_STEP_SUMMARY"]: summary };
  assert.equal(reportComparison(comparison("fail"), { environment, root }), 1);
  const stored = readStored(root);
  assert.equal(stored.schema, comparisonSchemaVersion);
  assert.equal(stored.mode, "stored");
  assert.equal(stored.rows.length, 1);
  assert.match(
    readFileSync(summary, "utf8"),
    /### Metrics: bbbbbbbbbbbb against aaaaaaaaaaaa/u,
  );
  assert.equal(
    reportComparison(comparison("unchanged"), { environment: {}, root }),
    0,
  );
});

void test("records that the base ran under the candidate's Node", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-compare-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const summary = join(root, "summary.md");
  writeFileSync(summary, "");
  const baseRuntime = "the base pins Node 0.0.1 and ran under Node 24.24.0";
  const environment = { ["GITHUB_STEP_SUMMARY"]: summary };
  assert.equal(
    reportComparison(
      { ...comparison("unchanged"), baseRuntime },
      { environment, root },
    ),
    0,
  );
  const stored = /** @type {{ base: { runtime?: string } }} */ (
    /** @type {unknown} */ (readStored(root))
  );
  assert.equal(stored.base.runtime, baseRuntime);
  assert.match(
    readFileSync(summary, "utf8"),
    /Base: the base pins Node 0\.0\.1/u,
  );
});

/** @param {string} key @param {string} metric */
const row = (key, metric) => ({
  base: 1,
  delta: 0,
  head: 1,
  key,
  metric,
  verdict: /** @type {const} */ ("unchanged"),
});

void test("selects rows by key or metric and rejects a key that matches none", () => {
  const rows = [
    row("cli.standalone.bytes", "cli.standalone.bytes"),
    row("package.pack.bytes[@maiaos/cli]", "package.pack.bytes"),
    row("package.pack.bytes[@maiaos/sdk]", "package.pack.bytes"),
  ];
  assert.deepEqual(
    selectRows(
      rows,
      "cli.standalone.bytes, package.pack.bytes[@maiaos/sdk]",
    ).map(({ key }) => key),
    ["cli.standalone.bytes", "package.pack.bytes[@maiaos/sdk]"],
  );
  assert.equal(selectRows(rows, "package.pack.bytes").length, 2);
  assert.throws(
    () => selectRows(rows, "cli.standalone.byte"),
    /--metrics matches no metric: cli\.standalone\.byte\./u,
  );
});

void test("a selected metric without a verdict fails instead of passing", () => {
  const rows = [
    {
      ...row("cli.standalone.bytes", "cli.standalone.bytes"),
      verdict: /** @type {const} */ ("new"),
    },
    row("package.pack.bytes[@maiaos/cli]", "package.pack.bytes"),
  ];
  assert.throws(
    () => selectRows(rows, "cli.standalone.bytes"),
    /needs a verdict[^]*cli\.standalone\.bytes \(new\)/u,
  );
  assert.equal(selectRows(rows, "package.pack.bytes").length, 1);
});

void test("a required metric needs a verdict too, and the error names the option", () => {
  const rows = [
    {
      ...row("cli.standalone.bytes", "cli.standalone.bytes"),
      verdict: /** @type {const} */ ("unavailable"),
    },
    row("package.pack.bytes[@maiaos/cli]", "package.pack.bytes"),
  ];
  assert.throws(
    () => selectRows(rows, "cli.standalone.bytes", "--require"),
    /--require needs a verdict[^]*cli\.standalone\.bytes \(unavailable\)/u,
  );
  assert.throws(
    () => selectRows(rows, "cli.standalone.byte", "--require"),
    /--require matches no metric/u,
  );
  assert.match(usage, /--require <keys>/u);
});

void test("a snapshot named for a commit holds that commit, clean", () => {
  const named = `${"a".repeat(40)}.json`;
  assert.doesNotThrow(() => {
    assertSnapshotMatchesName(named, snapshot("a", []));
  });
  assert.throws(() => {
    assertSnapshotMatchesName(named, snapshot("b", []));
  }, /not a{40}/u);
  assert.throws(() => {
    assertSnapshotMatchesName("other.json", {
      ...snapshot("a", []),
      source: { dirty: true, revision: "a".repeat(40) },
    });
  }, /dirty/u);
});

void test("only the size and health suites may take their base from the cache", () => {
  assert.deepEqual([...cachedSuites].toSorted(), ["health", "size"]);
});

const testIdentity = [
  "-c",
  "user.name=Maia tooling test",
  "-c",
  "user.email=tooling-test@example.invalid",
];

/** Sets the root `engines.node` of the checkout at `root`. @param {string} root @param {string} pin */
const pinNode = (root, pin) => {
  const path = join(root, "package.json");
  /** @type {{ engines?: Record<string, string> }} */
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const engines = { ...manifest.engines, node: pin };
  writeFileSync(
    path,
    `${JSON.stringify({ ...manifest, engines }, undefined, 2)}\n`,
  );
};

/**
 * A clone of this repository at HEAD whose root `package.json` pins Node
 * `pin` in a base commit, and whose next commit, the head, holds this
 * checkout's `scripts/` and pins the running Node, so the comparison under
 * test is the one in the working tree and a read of the head's pin instead
 * of the base's shows; its base cache lives in the clone's Git directory.
 * @param {import("node:test").TestContext} context @param {string} pin
 */
const cloneWithScripts = (context, pin) => {
  const clone = mkdtempSync(join(tmpdir(), "maia-metrics-reuse-"));
  context.after(() => {
    rmSync(clone, { force: true, recursive: true });
  });
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: clone }).trim();
  const head = runIsolatedGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: repositoryRoot,
  }).trim();
  git(["clone", "--quiet", "--shared", "--no-checkout", repositoryRoot, "."]);
  git(["checkout", "--quiet", "--detach", head]);
  pinNode(clone, pin);
  git(["add", "package.json"]);
  git([...testIdentity, "commit", "--quiet", "--allow-empty", "-m", "pin"]);
  const base = git(["rev-parse", "HEAD"]);
  cpSync(join(repositoryRoot, "scripts"), join(clone, "scripts"), {
    recursive: true,
  });
  symlinkSync(
    join(repositoryRoot, "node_modules"),
    join(clone, "node_modules"),
  );
  pinNode(clone, process.versions.node);
  git(["add", "scripts", "package.json"]);
  git([...testIdentity, "commit", "--quiet", "--allow-empty", "-m", "scripts"]);
  return { base, clone };
};

/**
 * The exit status and output of a health comparison in `clone` with `base`.
 * @param {string} clone @param {string} base
 * @param {Readonly<{ environment?: NodeJS.ProcessEnv; extra?: ReadonlyArray<string> }>} [options]
 */
const compareHealth = (clone, base, { environment, extra = [] } = {}) => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [
      join(clone, "scripts/metrics/compare/compare.mjs"),
      "--suite",
      "health",
      "--base",
      base,
      ...extra,
    ],
    { cwd: clone, encoding: "utf8", env: environment ?? process.env },
  );
  return { status, stdout };
};

/** The entries in the clone's shared base cache. @param {string} clone */
const cacheEntries = (clone) => {
  const directory = baseCacheDirectory(clone) ?? "";
  return existsSync(directory)
    ? readdirSync(directory).map((name) =>
        readFileSync(join(directory, name), "utf8"),
      )
    : [];
};

void test("a health comparison measures its base once, reads it from the base cache after, and measures it again for --keep-worktree", (context) => {
  const { base, clone } = cloneWithScripts(context, process.versions.node);
  /** @param {ReadonlyArray<string>} [extra] */
  const compare = (extra = []) => {
    const { status, stdout } = compareHealth(clone, base, { extra });
    assert.equal(status, 0, stdout);
    return stdout;
  };
  const short = base.slice(0, 12);
  assert.match(compare(), new RegExp(`^Base ${short} in `, "mu"), "cold");
  assert.match(
    compare(),
    new RegExp(`^Base ${short} from the base cache$`, "mu"),
    "warm",
  );
  const kept = compare(["--keep-worktree"]);
  const path = /^Base worktree kept at (.+)$/mu.exec(kept)?.[1];
  if (path !== undefined) {
    context.after(() => {
      rmSync(path, { force: true, recursive: true });
    });
  }
  assert.match(kept, new RegExp(`^Base ${short} in `, "mu"), "inspection");
  assert.ok(path !== undefined, "the worktree is kept");
});

/**
 * Keeps the base snapshot a comparison in `clone` recorded for `base` as a
 * valid base cache entry for its exact key.
 * @param {string} clone @param {string} base
 */
const seedBaseCache = (clone, base) => {
  const key = baseCacheKey(clone, base, ["health"]);
  assert.ok(key !== undefined);
  const recorded = /** @type {import("../snapshot/index.mjs").Snapshot} */ (
    /** @type {unknown} */ ({ source: { dirty: false, revision: base } })
  );
  const snapshot = readSnapshot(snapshotPath(clone, recorded));
  assert.ok(writeCachedBase(baseCacheDirectory(clone) ?? "", key, snapshot));
};

/** The `base.runtime` of the one stored comparison of `short`. @param {string} clone @param {string} short */
const storedRuntime = (clone, short) => {
  const directory = join(clone, ".artifacts/metrics");
  const stored = readdirSync(directory).filter((name) =>
    name.startsWith(`compare-${short}-`),
  );
  assert.equal(stored.length, 1);
  const document = /** @type {{ base: { runtime?: string } }} */ (
    JSON.parse(readFileSync(join(directory, stored[0] ?? ""), "utf8"))
  );
  return document.base.runtime;
};

void test("a health comparison of a base that pins another Node says so and never reads or writes the base cache", (context) => {
  const { base, clone } = cloneWithScripts(context, "0.0.1");
  const short = base.slice(0, 12);
  const note = `Base: the base pins Node 0.0.1 and was measured under Node ${process.versions.node}, the candidate's, without installing it.`;
  /** @param {string} run */
  const coldWithNote = (run) => {
    const { status, stdout } = compareHealth(clone, base);
    assert.equal(status, 0, stdout);
    assert.match(stdout, new RegExp(`^Base ${short} in `, "mu"), run);
    assert.ok(stdout.includes(note), run);
  };
  coldWithNote("cold");
  assert.deepEqual(cacheEntries(clone), [], "the first run keeps nothing");
  // A valid entry for this exact key, as an earlier release could write:
  // the next run measures cold anyway and leaves the entry alone.
  seedBaseCache(clone, base);
  const seeded = cacheEntries(clone);
  assert.equal(seeded.length, 1);
  coldWithNote("cold again");
  assert.deepEqual(cacheEntries(clone), seeded, "the entry is untouched");
  assert.equal(storedRuntime(clone, short), note.slice("Base: ".length, -1));
});

/**
 * An environment whose `git` fails `git show <base>:package.json` alone,
 * with status 128, and runs every other command.
 * @param {import("node:test").TestContext} context @param {string} base
 * @returns {NodeJS.ProcessEnv}
 */
const failingManifestRead = (context, base) => {
  const path = process.env.PATH ?? "";
  const realGit = path
    .split(delimiter)
    .map((directory) => join(directory, "git"))
    .find((candidate) => existsSync(candidate));
  assert.ok(realGit !== undefined, "git on PATH");
  const shim = mkdtempSync(join(tmpdir(), "maia-metrics-git-shim-"));
  context.after(() => {
    rmSync(shim, { force: true, recursive: true });
  });
  mkdirSync(join(shim, "bin"));
  writeFileSync(
    join(shim, "bin/git"),
    [
      "#!/bin/sh",
      `for argument in "$@"; do [ "$argument" = ${base}:package.json ] && exit 128; done`,
      `exec ${JSON.stringify(realGit)} "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(join(shim, "bin/git"), 0o755);
  return {
    ...process.env,
    ["PATH"]: `${join(shim, "bin")}${delimiter}${path}`,
  };
};

void test("a health comparison whose base manifest cannot be read fails before the base cache", (context) => {
  const { base, clone } = cloneWithScripts(context, process.versions.node);
  const failing = { environment: failingManifestRead(context, base) };
  const short = base.slice(0, 12);
  const first = compareHealth(clone, base, failing);
  assert.notEqual(first.status, 0, first.stdout);
  assert.deepEqual(cacheEntries(clone), [], "a failed read keeps nothing");
  const cold = compareHealth(clone, base);
  assert.equal(cold.status, 0, cold.stdout);
  assert.equal(cacheEntries(clone).length, 1, "a readable base is kept");
  const second = compareHealth(clone, base, failing);
  assert.notEqual(second.status, 0, second.stdout);
  assert.doesNotMatch(
    second.stdout,
    new RegExp(`^Base ${short} from the base cache$`, "mu"),
  );
});
