import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  baseRuntimeNote,
  defaultBase,
  prepareBaseWorktree,
  resolveCommit,
  withBaseWorktree,
} from "./worktree.mjs";

/** @param {string} root @param {string} content */
const commitFile = (root, content) => {
  writeFileSync(join(root, "value.txt"), content);
  runIsolatedGit({ arguments: ["add", "value.txt"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", content],
    cwd: root,
  });
  return runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim();
};

/** @param {import("node:test").TestContext} context */
const createRepository = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-worktree-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  return root;
};

void test("resolves the default base from origin/main", (context) => {
  const root = createRepository(context);
  const first = commitFile(root, "first");
  const second = commitFile(root, "second");
  assert.equal(resolveCommit(root, "HEAD~1"), first);
  assert.throws(() => resolveCommit(root, "no-such-ref"), /rev-parse/u);
  assert.throws(() => defaultBase(root), /origin\/main is unavailable/u);
  runIsolatedGit({
    arguments: ["update-ref", "refs/remotes/origin/main", first],
    cwd: root,
  });
  assert.equal(defaultBase(root), first, "where HEAD left origin/main");
  runIsolatedGit({
    arguments: ["update-ref", "refs/remotes/origin/main", second],
    cwd: root,
  });
  assert.equal(
    defaultBase(root),
    first,
    "HEAD on origin/main compares with its parent",
  );
});

void test("measures the base in a temporary worktree and removes it", (context) => {
  const root = createRepository(context);
  const first = commitFile(root, "first");
  commitFile(root, "second");
  const kept = withBaseWorktree(
    { commit: first, keep: false, root },
    (path) => {
      assert.equal(readFileSync(join(path, "value.txt"), "utf8"), "first");
      assert.match(path, /maia-metrics-base-/u);
      return path;
    },
  );
  assert.equal(existsSync(kept), false);
  assert.doesNotMatch(
    runIsolatedGit({ arguments: ["worktree", "list"], cwd: root }),
    /maia-metrics-base-/u,
  );
  assert.throws(() =>
    withBaseWorktree({ commit: first, keep: false, root }, () => {
      throw new Error("measurement failed");
    }),
  );
  assert.doesNotMatch(
    runIsolatedGit({ arguments: ["worktree", "list"], cwd: root }),
    /maia-metrics-base-/u,
    "a failed measurement removes the worktree too",
  );
});

/** Every path under `path`, links skipped, that group or others can write. @param {string} path @returns {ReadonlyArray<string>} */
const writablePaths = (path) => {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) return [];
  const own = (stats.mode & 0o022) === 0 ? [] : [path];
  return stats.isDirectory()
    ? [
        ...own,
        ...readdirSync(path).flatMap((name) => writablePaths(join(path, name))),
      ]
    : own;
};

void test("a base checkout made under umask 0002 is installed with no file group or others can write", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-base-install-"));
  const previous = process.umask(0o002);
  context.after(() => {
    process.umask(previous);
    rmSync(root, { force: true, recursive: true });
  });
  writeFileSync(
    join(root, "package.json"),
    '{"name":"fixture","private":true}\n',
  );
  chmodSync(join(root, "package.json"), 0o664);
  prepareBaseWorktree(root, {
    build: false,
    cacheDirectory: join(root, ".cache"),
  });
  assert.ok(existsSync(join(root, "node_modules")));
  assert.deepEqual(
    writablePaths(root).filter((path) => path !== root),
    [],
  );
});

void test("the base install and build run under umask 022, and the caller's umask comes back", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-base-mask-"));
  const record = join(root, "masks");
  const savedPath = process.env.PATH;
  const callerMask = process.umask(0o002);
  context.after(() => {
    process.umask(callerMask);
    process.env.PATH = savedPath;
    rmSync(root, { force: true, recursive: true });
  });
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/pnpm"), `#!/bin/sh\numask >> '${record}'\n`);
  chmodSync(join(root, "bin/pnpm"), 0o755);
  process.env.PATH = `${join(root, "bin")}${delimiter}${savedPath ?? ""}`;
  prepareBaseWorktree(root, { build: true, cacheDirectory: root });
  assert.deepEqual(readFileSync(record, "utf8"), "0022\n0022\n");
  assert.equal(process.umask(0o002), 0o002, "the caller's umask");
});

/** A base checkout that pins `node` with engine-strict on, as the workspace does. @param {import("node:test").TestContext} context @param {string} node */
const pinnedBase = (context, node) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-base-engine-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ engines: { node }, name: "fixture", private: true })}\n`,
  );
  writeFileSync(join(root, "pnpm-workspace.yaml"), "engineStrict: true\n");
  return root;
};

void test("a base that pins another Node installs under the candidate's Node", (context) => {
  const root = pinnedBase(context, "0.0.1");
  prepareBaseWorktree(root, {
    build: false,
    cacheDirectory: join(root, ".cache"),
  });
  assert.ok(existsSync(join(root, "node_modules")));
});

/**
 * The arguments each pnpm call of a base install passes, one per line with
 * an empty line after each call, from a pnpm stub that records them in its
 * working directory and fails the offline attempt, so the retry runs too.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<Record<string, unknown>>} manifest the base's package.json
 */
const recordedInstall = (context, manifest) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-base-argv-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  mkdirSync(join(root, "bin"));
  writeFileSync(
    join(root, "bin/pnpm"),
    [
      "#!/bin/sh",
      "printf '%s\\n' \"$@\" '' >> arguments",
      'for argument in "$@"; do [ "$argument" = --offline ] && exit 1; done',
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(join(root, "bin/pnpm"), 0o755);
  writeFileSync(join(root, "package.json"), `${JSON.stringify(manifest)}\n`);
  const savedPath = process.env.PATH;
  process.env.PATH = `${join(root, "bin")}${delimiter}${savedPath ?? ""}`;
  try {
    prepareBaseWorktree(root, { build: false, cacheDirectory: root });
  } finally {
    process.env.PATH = savedPath;
  }
  return readFileSync(join(root, "arguments"), "utf8");
};

/** @param {ReadonlyArray<string>} extra */
const installCalls = (extra) =>
  ["--offline", "--prefer-offline"]
    .map((mode) =>
      [
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        ...extra,
        mode,
        "",
      ].join("\n"),
    )
    .join("\n")
    .concat("\n");

void test("engine-strict goes off for a base install alone when the base pins another exact Node", (context) => {
  ["0.0.1", "v0.0.1", " 0.0.1 ", "0.0.0"].forEach((node) => {
    assert.equal(
      recordedInstall(context, { engines: { node } }),
      installCalls(["--config.engine-strict=false"]),
      node,
    );
  });
});

void test("engine-strict stays on for a base on the candidate's Node, a range, a malformed pin or no pin", (context) => {
  const runtime = process.versions.node;
  /** @type {ReadonlyArray<Readonly<Record<string, unknown>>>} */
  const manifests = [
    { engines: { node: runtime } },
    { engines: { node: `v${runtime}` } },
    { engines: { node: ">=24.22 <25" } },
    { engines: { node: "0.0.x" } },
    { engines: { node: "024.24.0" } },
    { engines: { node: "v24.024.0" } },
    { engines: { node: "24.24.00" } },
    { engines: { node: "vv24.24.0" } },
    { engines: { node: "99999999999999999999.0.0" } },
    { engines: { pnpm: "0.0.1" } },
    { engines: { node: 24 } },
    { name: "fixture" },
  ];
  manifests.forEach((manifest) => {
    assert.equal(
      recordedInstall(context, manifest),
      installCalls([]),
      JSON.stringify(manifest),
    );
  });
});

void test("the note names the pin, the running Node and whether the base was installed", () => {
  const runtime = process.versions.node;
  assert.equal(
    baseRuntimeNote("0.0.1", true),
    `the base pins Node 0.0.1 and was measured under Node ${runtime}, the candidate's, with engine-strict off for its install`,
  );
  assert.equal(
    baseRuntimeNote("0.0.1", false),
    `the base pins Node 0.0.1 and was measured under Node ${runtime}, the candidate's, without installing it`,
  );
});
