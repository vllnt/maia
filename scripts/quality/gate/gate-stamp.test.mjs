import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  coverageCovers,
  coveringStamp,
  nodeIdentity,
  runStamped,
  stampLifetimeMilliseconds,
} from "./gate-stamp.mjs";

const start = Date.parse("2026-10-23T10:00:00Z");

/** What the fixture's turbo.json hashes: a global, build names, PATH and a wildcard. */
const turboSettings = {
  globalEnv: ["STAMP_GLOBAL"],
  globalPassThroughEnv: ["STAMP_GLOBAL_PASSED"],
  tasks: {
    build: {
      env: ["MAIA_SOURCE_REVISION", "PATH", "STAMP_MODE_*"],
    },
    test: { passThroughEnv: ["STAMP_TASK_PASSED"] },
  },
};
const turboConfig = JSON.stringify(turboSettings);

/**
 * Where Git keeps the stamps of the worktree at `root`.
 * @param {string} root
 */
const storedPath = (root) =>
  resolve(
    root,
    runIsolatedGit({
      arguments: ["rev-parse", "--git-path", "maia-gate-stamps"],
      cwd: root,
    }).trim(),
  );

/**
 * A fake gate in the repository at `root`, compared against `base` as
 * `pnpm check:changed` does, in an empty environment unless stated.
 * @param {string} root @param {string} base
 */
const gateIn =
  (root, base) =>
  (
    /** @type {Readonly<{ environment?: Readonly<NodeJS.ProcessEnv>; from?: string; now?: number; run?: (base: string | undefined) => import("./gate-stamp.mjs").RunOutcome }>} */ {
      environment = {},
      from = base,
      now = start,
      run = () => 0,
    } = {},
  ) =>
    runStamped({ environment, from, now, root, run });

/**
 * The stamp that covers a push of `sha`, which defaults to HEAD, compared
 * against `base`, in an empty environment unless stated.
 * @param {string} root @param {string} base
 */
const coveringIn =
  (root, base) =>
  (
    /** @type {{ base?: string; environment?: Readonly<NodeJS.ProcessEnv>; node?: string; now?: number; required?: import("./gate-stamp.mjs").StampCoverage | (() => import("./gate-stamp.mjs").StampCoverage | undefined); root?: string; sha?: string }} */ options = {},
  ) =>
    coveringStamp({
      base,
      environment: {},
      now: start,
      root,
      sha: "HEAD",
      ...options,
    });

/**
 * A fixture repository with the commits `base` (which ignores `dist/` and
 * holds the turbo.json) and `head`.
 * @param {import("node:test").TestContext} context
 */
const stampRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-gate-stamp-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  const write = (/** @type {string} */ name, /** @type {string} */ text) => {
    writeFileSync(join(root, name), `${text}\n`);
  };
  const commitFile = (/** @type {string} */ name, text = name) => {
    write(name, text);
    git(["add", name]);
    git(["commit", "--quiet", "--message", name]);
    return git(["rev-parse", "HEAD"]);
  };
  write("turbo.json", turboConfig);
  git(["add", "turbo.json"]);
  const base = commitFile(".gitignore", "dist/");
  const head = commitFile("feature");
  const covering = coveringIn(root, base);
  const gate = gateIn(root, base);
  const stored = () => storedPath(root);
  return { base, commitFile, covering, gate, git, head, root, stored, write };
};

void test("records a stamp when the gate passes on a tree that stays clean", (context) => {
  const { base, covering, gate, git } = stampRepository(context);
  const result = gate();
  const { environment, ...recorded } = result.stamp ?? {};
  assert.equal(result.code, 0);
  assert.deepEqual(recorded, {
    at: new Date(start).toISOString(),
    base,
    node: nodeIdentity(),
    tree: git(["rev-parse", "HEAD^{tree}"]),
  });
  assert.match(environment ?? "", /^[0-9a-f]{64}$/u);
  assert.deepEqual(covering(), result.stamp);
});

void test("records nothing when the gate fails, and returns its code", (context) => {
  const { covering, gate } = stampRepository(context);
  const result = gate({ run: () => 1 });
  assert.equal(result.code, 1);
  assert.equal(result.stamp, undefined);
  assert.equal(covering(), undefined);
});

void test("a timed gate keeps its whole seconds in the stamp; a quick one writes the older line, which still covers a push", (context) => {
  const { base, covering, gate, root, stored } = stampRepository(context);
  const ticks = [start, start + 90_400];
  const timed = runStamped({
    clock: () => ticks.shift() ?? start,
    environment: {},
    from: base,
    now: start,
    root,
    run: () => 0,
    timed: true,
  });
  assert.equal(timed.stamp?.seconds, "90");
  assert.match(readFileSync(stored(), "utf8"), / [0-9a-f]{64} 90\n$/u);
  assert.deepEqual(covering(), timed.stamp);
  const quick = gate();
  assert.equal(quick.stamp?.seconds, undefined);
  assert.match(readFileSync(stored(), "utf8"), / [0-9a-f]{64}\n$/u);
  assert.deepEqual(covering(), quick.stamp);
});

/**
 * What a change to the fixture can use.
 * @typedef {Readonly<{
 *   git: (arguments_: ReadonlyArray<string>) => string;
 *   root: string;
 *   write: (name: string, text: string) => void;
 * }>} Tools
 */

/** @typedef {(tools: Tools) => void} Change */

/**
 * Changes that leave the tree dirty, applied before or during a gate run, and
 * the changes that undo them.
 * @type {Readonly<Record<string, Readonly<{ clean: Change; dirty: Change }>>>}
 */
const dirtyings = {
  ["a modified tracked file"]: {
    clean: ({ write }) => {
      write("feature", "feature");
    },
    dirty: ({ write }) => {
      write("feature", "edited");
    },
  },
  ["a new untracked file"]: {
    clean: ({ root }) => {
      rmSync(join(root, "scratch"));
    },
    dirty: ({ write }) => {
      write("scratch", "scratch");
    },
  },
  ["a staged file"]: {
    clean: ({ git }) => {
      git(["rm", "--quiet", "--force", "staged"]);
    },
    dirty: ({ git, write }) => {
      write("staged", "staged");
      git(["add", "staged"]);
    },
  },
};

/**
 * A gate that did not record a stamp.
 * @param {Readonly<{ covering: () => unknown }>} repository
 * @param {Readonly<{ stamp?: unknown }>} result
 */
const assertUnstamped = ({ covering }, { stamp }) => {
  assert.equal(stamp, undefined);
  assert.equal(covering(), undefined);
};

// Each case isolates one guard: the check after the run catches dirt the run
// leaves, and the check before it catches dirt the run cleans up.
Object.entries(dirtyings).forEach(([name, { clean, dirty }]) => {
  void test(`records nothing when the run leaves ${name}`, (context) => {
    const repository = stampRepository(context);
    assertUnstamped(
      repository,
      repository.gate({
        run: () => {
          dirty(repository);
          return 0;
        },
      }),
    );
  });

  void test(`records nothing when ${name} is gone by the end of the run`, (context) => {
    const repository = stampRepository(context);
    dirty(repository);
    const result = repository.gate({
      run: () => {
        clean(repository);
        return 0;
      },
    });
    assert.equal(result.code, 0, "the gate result is unchanged");
    assertUnstamped(repository, result);
  });
});

void test("records nothing when a commit with another tree lands while the gate plans or runs", (context) => {
  const { commitFile, covering, gate } = stampRepository(context);
  const result = gate({
    run: () => {
      commitFile("later");
      return 0;
    },
  });
  assert.equal(result.stamp, undefined);
  assert.equal(covering(), undefined);
});

void test("hands the gate the base it pinned, whatever moves while it plans", (context) => {
  const { base, gate, git, head } = stampRepository(context);
  git(["branch", "moving", base]);
  /** @type {string | undefined} */
  let planned;
  const result = gate({
    from: "moving",
    run: (pinned) => {
      planned = pinned;
      git(["update-ref", "refs/heads/moving", head]);
      return 0;
    },
  });
  assert.equal(planned, base, "the gate plans against the pinned base");
  assert.equal(result.stamp?.base, base, "and the stamp records that base");
});

void test("ignores the build outputs Git ignores", (context) => {
  const { gate, root } = stampRepository(context);
  const result = gate({
    run: () => {
      mkdirSync(join(root, "dist"));
      writeFileSync(join(root, "dist", "main.js"), "built\n");
      return 0;
    },
  });
  assert.notEqual(result.stamp, undefined);
});

void test("an empty commit has the stamped tree, so the stamp covers it", (context) => {
  const { covering, gate, git, head } = stampRepository(context);
  gate({ from: head });
  git(["commit", "--quiet", "--allow-empty", "--message", "trailer"]);
  assert.notEqual(
    covering({ base: head, sha: "HEAD" }),
    undefined,
    "a push since the previous commit",
  );
});

void test("a commit with another tree has no stamp", (context) => {
  const { commitFile, covering, gate } = stampRepository(context);
  gate();
  commitFile("another");
  assert.equal(covering(), undefined);
});

void test("a stamp expires after its lifetime", (context) => {
  const { covering, gate } = stampRepository(context);
  gate();
  assert.notEqual(
    covering({ now: start + stampLifetimeMilliseconds - 1 }),
    undefined,
  );
  assert.equal(
    covering({ now: start + stampLifetimeMilliseconds + 1 }),
    undefined,
  );
});

void test("a stamp from another Node version or another install of it does not count", (context) => {
  const { covering, gate } = stampRepository(context);
  gate();
  assert.notEqual(covering(), undefined);
  assert.equal(covering({ node: "v0.0.0" }), undefined);
  assert.equal(
    covering({ node: `${process.version}@${"0".repeat(16)}` }),
    undefined,
  );
});

void test("a Node identity names the version and the install behind the path", (context) => {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), "maia-node-identity-")),
  );
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const first = join(directory, "first");
  const second = join(directory, "second");
  const link = join(directory, "link");
  writeFileSync(first, "");
  writeFileSync(second, "");
  symlinkSync(first, link);
  assert.match(nodeIdentity(), /^v\d+\.\d+\.\d+@[0-9a-f]{16}$/u);
  assert.notEqual(nodeIdentity(first), nodeIdentity(second));
  assert.equal(nodeIdentity(link), nodeIdentity(first), "a link is its target");
});

void test("a stamp covers a push with the same base and no other", (context) => {
  const { base, covering, gate, head } = stampRepository(context);
  gate({ from: head });
  assert.equal(
    covering({ base }),
    undefined,
    "a gate that checked since the head leaves the earlier commits unchecked",
  );
  assert.notEqual(covering({ base: head }), undefined, "the same base");
  assert.equal(
    covering({ base: "refs/maia/no-such-ref" }),
    undefined,
    "an unknown base",
  );
});

void test("a stamp from an older base does not cover a push from a later one", (context) => {
  const { covering, gate, head } = stampRepository(context);
  gate();
  assert.equal(covering({ base: head }), undefined);
});

void test("a stamp from before a revert does not cover what the revert undoes", (context) => {
  const { base, commitFile, covering, gate, git, head } =
    stampRepository(context);
  git(["revert", "--no-edit", head]);
  commitFile("docs");
  gate();
  assert.notEqual(covering(), undefined, "the whole change from the base");
  assert.equal(
    covering({ base: head }),
    undefined,
    "from the base the revert leaves only docs; from the commit it reverts, source",
  );
  assert.equal(git(["rev-parse", "HEAD~2"]), head);
  assert.equal(git(["merge-base", base, "HEAD"]), base);
});

/** @type {import("./gate-stamp.mjs").StampCoverage} */
const fullQuickCoverage = {
  format: ["docs/a.md", "scripts/a.mjs"],
  lint: ["scripts/a.mjs"],
  tests: ["scripts/a.test.mjs", "services/node/src/a.test.ts"],
  typecheck: true,
  v: 1,
};

/** @type {import("./gate-stamp.mjs").StampCoverage} */
const narrowerCoverage = {
  format: ["scripts/a.mjs"],
  lint: ["scripts/a.mjs"],
  tests: ["scripts/a.test.mjs"],
  typecheck: true,
  v: 1,
};

/** @returns {import("./gate-stamp.mjs").StampCoverage | undefined} */
const noRequiredCoverage = () => {
  return;
};

void test("a stamp with coverage hits across bases only when every required check ran", (context) => {
  const { commitFile, covering, gate, head } = stampRepository(context);
  commitFile("next");
  const stamped = gate({
    run: () => ({ code: 0, coverage: fullQuickCoverage }),
  }).stamp;
  const check = (
    /** @type {{ environment?: Readonly<NodeJS.ProcessEnv>; node?: string; now?: number }} */ extra = {},
  ) => covering({ base: head, required: narrowerCoverage, ...extra });
  assert.deepEqual(check(), stamped);
  assert.equal(check({ node: "v0.0.0" }), undefined);
  assert.equal(check({ environment: { ["STAMP_GLOBAL"]: "1" } }), undefined);
  assert.equal(
    check({ now: start + stampLifetimeMilliseconds + 1 }),
    undefined,
  );
  commitFile("different-tree");
  assert.equal(check(), undefined);
});

void test("a stamp with coverage misses on omitted checks, capped tests, truncated header, or wrong version", (context) => {
  const { base, commitFile, covering, gate, head, stored } =
    stampRepository(context);
  commitFile("next");
  gate({ run: () => ({ code: 0, coverage: fullQuickCoverage }) });
  const miss = (
    /** @type {Partial<import("./gate-stamp.mjs").StampCoverage>} */ extra,
  ) => covering({ base: head, required: { ...fullQuickCoverage, ...extra } });
  assert.equal(miss({ tests: ["scripts/omitted-by-cap.test.mjs"] }), undefined);
  assert.equal(miss({ format: ["docs/unchecked.md"] }), undefined);
  assert.equal(miss({ lint: "all" }), undefined);
  assert.equal(
    covering({ base: head, required: noRequiredCoverage }),
    undefined,
  );
  const header = readFileSync(stored(), "utf8").split("\n")[0] ?? "";
  writeFileSync(stored(), `${header}\n`);
  assert.equal(
    covering({ base, required: fullQuickCoverage }),
    undefined,
    "truncated header-only stamp never satisfies required coverage even on exact base",
  );
  writeFileSync(
    stored(),
    `${header}\n${JSON.stringify({ ...fullQuickCoverage, v: 2 })}\n`,
  );
  assert.equal(covering({ base, required: fullQuickCoverage }), undefined);
  writeFileSync(stored(), `${header}\n{bad-json\n`);
  assert.equal(covering({ base, required: fullQuickCoverage }), undefined);
});

/** @type {import("./gate-stamp.mjs").StampCoverage} */
const fullGateCoverage = {
  format: "all",
  lint: "all",
  tests: ["tooling:*", "pkg:services/node"],
  typecheck: true,
  v: 1,
};

/**
 * @param {Partial<import("./gate-stamp.mjs").StampCoverage>} need
 * @param {Partial<import("./gate-stamp.mjs").StampCoverage>} [have]
 */
const fullGateCovers = (need, have = {}) =>
  coverageCovers(
    { ...fullGateCoverage, ...have },
    { ...fullQuickCoverage, ...need },
  );

void test("coverage restricts format:all, tooling:*, and cached lint to what those runners check", () => {
  assert.equal(fullGateCovers({}), true);
  assert.equal(
    fullGateCovers({ format: ["extensions/maia/board/views/board.json"] }),
    true,
  );
  assert.equal(fullGateCovers({ format: ["plugins/maia/.mcp.json"] }), false);
  assert.equal(
    fullGateCovers({ tests: ["apps/desktop/scripts/channel-build.test.mjs"] }),
    false,
  );
  assert.equal(fullGateCovers({ lint: "all-uncached" }), false);
  assert.equal(
    fullGateCovers({ lint: "all-uncached" }, { lint: "all-uncached" }),
    true,
  );
});

void test("records nothing when the gate has no base to compare", (context) => {
  const { covering, gate } = stampRepository(context);
  const result = gate({ from: "refs/maia/no-such-ref" });
  assert.equal(result.stamp, undefined);
  assert.equal(covering(), undefined);
});

/** The environment the fixture's gate ran in. */
const stamped = { ["MAIA_SOURCE_REVISION"]: "stamped" };

/**
 * Environments at push time that differ from `stamped` in one way, and
 * whether a stamp must tell them apart, by what the fixture's turbo.json
 * hashes.
 * @type {ReadonlyArray<Readonly<{ changes: boolean; name: string; variables: Readonly<NodeJS.ProcessEnv> }>>}
 */
const environments = [
  {
    changes: true,
    name: "a changed build variable",
    variables: { ["MAIA_SOURCE_REVISION"]: "other" },
  },
  { changes: true, name: "a cleared build variable", variables: {} },
  {
    changes: true,
    name: "a set global variable",
    variables: { ...stamped, ["STAMP_GLOBAL"]: "1" },
  },
  {
    changes: true,
    name: "a set wildcard variable",
    variables: { ...stamped, ["STAMP_MODE_FAST"]: "1" },
  },
  {
    changes: false,
    name: "a name the wildcard does not match",
    variables: { ...stamped, ["XSTAMP_MODE_FAST"]: "1" },
  },
  {
    changes: false,
    name: "variables turbo only passes through",
    variables: {
      ...stamped,
      ["HOME"]: "/elsewhere",
      ["STAMP_GLOBAL_PASSED"]: "1",
      ["STAMP_TASK_PASSED"]: "1",
    },
  },
];

environments.forEach(({ changes, name, variables }) => {
  void test(`${changes ? "a stamp does not cover" : "a stamp still covers"} ${name}`, (context) => {
    const { covering, gate } = stampRepository(context);
    gate({ environment: stamped });
    assert.equal(covering({ environment: variables }) === undefined, changes);
  });
});

const searchPath = ["/usr/local/bin", "/usr/bin"];

/** @param {string} root */
const gitExecPath = (root) =>
  runIsolatedGit({ arguments: ["--exec-path"], cwd: root }).trim();

/**
 * @param {string} root @param {...string} parts
 */
const binIn = (root, ...parts) => join(root, ...parts, "node_modules", ".bin");

/**
 * PATH values at push time against `searchPath` at gate time, and whether a
 * stamp must tell them apart. Git and pnpm put the directories of this
 * checkout in front of PATH, which changes no lookup. Any other directory,
 * another worktree's `node_modules/.bin` included, can hold another runner.
 * @type {ReadonlyArray<Readonly<{ changes: boolean; directories: ((root: string) => ReadonlyArray<string>) | undefined; name: string }>>}
 */
const paths = [
  {
    changes: true,
    directories: () => ["/opt/codex/bin", ...searchPath],
    name: "a PATH with another directory",
  },
  {
    changes: true,
    directories: () => searchPath.toReversed(),
    name: "a PATH in another order",
  },
  { changes: true, directories: undefined, name: "a cleared PATH" },
  {
    changes: false,
    directories: (root) => [
      gitExecPath(root),
      "./node_modules/.bin",
      binIn(root),
      binIn(root, "packages", "core"),
      ...searchPath,
    ],
    name: "the directories Git and pnpm put in front of PATH for this checkout",
  },
  {
    changes: true,
    directories: (root) => [
      binIn(dirname(root), "another-worktree"),
      ...searchPath,
    ],
    name: "another worktree's node_modules/.bin",
  },
  {
    changes: true,
    directories: () => ["/opt/another-git/libexec/git-core", ...searchPath],
    name: "the exec directory of another Git",
  },
  {
    changes: false,
    directories: () => [...searchPath, "/usr/local/bin"],
    name: "a repeated PATH directory",
  },
];

paths.forEach(({ changes, directories, name }) => {
  void test(`${changes ? "a stamp does not cover" : "a stamp still covers"} ${name}`, (context) => {
    const { commitFile, covering, gate, root } = stampRepository(context);
    mkdirSync(join(root, "packages", "core"), { recursive: true });
    commitFile(join("packages", "core", "package.json"), "{}");
    gate({
      environment: { ...stamped, ["PATH"]: searchPath.join(delimiter) },
    });
    const environment =
      directories === undefined
        ? stamped
        : { ...stamped, ["PATH"]: directories(root).join(delimiter) };
    assert.equal(covering({ environment }) === undefined, changes);
  });
});

void test("a GIT_EXEC_PATH override is not Git's exec directory, so a stamp tells it apart", (context) => {
  const { covering, gate, root } = stampRepository(context);
  gate({ environment: { ...stamped, ["PATH"]: searchPath.join(delimiter) } });
  // Git reads the override from the process environment, not from `stamped`.
  const name = "GIT_EXEC_PATH";
  const inherited = process.env[name];
  context.after(() => {
    if (inherited === undefined) Reflect.deleteProperty(process.env, name);
    else Reflect.set(process.env, name, inherited);
  });
  /** Whether the stamp covers a push that runs Git from `directory`. @param {string} directory */
  const covered = (directory) => {
    Reflect.set(process.env, name, directory);
    const path = [directory, ...searchPath].join(delimiter);
    return (
      covering({ environment: { ...stamped, ["PATH"]: path } }) !== undefined
    );
  };
  assert.equal(
    covered(gitExecPath(root)),
    true,
    "the one Git exports to a hook",
  );
  assert.equal(
    covered(binIn(dirname(root), "another-worktree")),
    false,
    "an override can hold another runner",
  );
});

/**
 * A pnpm install in a temporary directory, laid out as the real one: a link
 * (what `npm_execpath` names) to `pnpm/bin/<name>`, beside `pnpm/dist`.
 * @param {import("node:test").TestContext} context @param {string} name
 */
const pnpmInstall = (context, name) => {
  const install = realpathSync(mkdtempSync(join(tmpdir(), "maia-pnpm-")));
  context.after(() => {
    rmSync(install, { force: true, recursive: true });
  });
  const executable = join(install, "pnpm", "bin", name);
  mkdirSync(dirname(executable), { recursive: true });
  mkdirSync(join(install, "bin"));
  writeFileSync(executable, "");
  const link = join(install, "bin", "pnpm");
  symlinkSync(executable, link);
  return { install, link, shim: join(install, "pnpm", "dist", "node-gyp-bin") };
};

/** The environment of a gate whose PATH starts with `directory`, run by `executable`. @param {string} directory @param {string | undefined} executable */
const pnpmGate = (directory, executable) => ({
  ...stamped,
  ...(executable === undefined ? {} : { ["npm_execpath"]: executable }),
  ["PATH"]: [directory, ...searchPath].join(delimiter),
});

["pnpm.cjs", "pnpm.mjs"].forEach((name) => {
  void test(`the node-gyp-bin of the ${name} that ran the gate leaves the digest, and no other does`, (context) => {
    const { covering, gate } = stampRepository(context);
    const { link, shim } = pnpmInstall(context, name);
    gate({ environment: pnpmGate(shim, link) });
    assert.notEqual(
      covering({
        environment: { ...stamped, ["PATH"]: searchPath.join(delimiter) },
      }),
      undefined,
      "a hook runs without pnpm's shim",
    );
    assert.equal(
      covering({
        environment: pnpmGate("/tmp/user/pnpm/dist/node-gyp-bin", link),
      }),
      undefined,
      "a foreign directory with the same ending can hold another runner",
    );
  });
});

void test("a missing, empty or foreign npm_execpath exempts no directory", (context) => {
  const { install, shim } = pnpmInstall(context, "pnpm.cjs");
  const lookalike = (/** @type {Array<string>} */ ...parts) => {
    const file = join(install, "pnpm", ...parts);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    return file;
  };
  const current = resolve(process.cwd(), "../../dist/node-gyp-bin");
  /** @type {ReadonlyArray<readonly [string | undefined, string]>} */
  const cases = [
    [undefined, current],
    ["", current],
    [lookalike("bin", "other.cjs"), shim],
    [lookalike("lib", "pnpm.cjs"), shim],
  ];
  cases.forEach(([executable, directory]) => {
    const { covering, gate } = stampRepository(context);
    gate({ environment: pnpmGate(directory, executable) });
    assert.equal(
      covering({
        environment: { ...stamped, ["PATH"]: searchPath.join(delimiter) },
      }),
      undefined,
      `${String(executable)} exempted ${directory}`,
    );
  });
});

/** The repository's own turbo.json, which decides what the stamp binds. */
const repositoryTurbo = readFileSync(
  fileURLToPath(new URL("../../../turbo.json", import.meta.url)),
  "utf8",
);

/** MAIA_ names the repository's turbo.json passes through and a stamp leaves unbound. */
const unboundOnPurpose = new Set([
  "MAIA_DESKTOP_NODE_RELEASE", // the release build:app bundles; no test reads it
  "MAIA_GATE_CONCURRENCY", // the Turborepo task limit, not which tasks run
  "MAIA_GATE_LOCKED", // the gate holds the host lock
  "MAIA_GIT_MANAGER_MIGRATION_EVIDENCE", // feeds a script helper, no test
  "MAIA_HOME", // the gate gives each test run a throwaway one
  "MAIA_LIVE_NATIVE_TEST_BINARY", // live checks run outside the test task
  "MAIA_LIVE_VOICE",
]);

void test("a stamp does not cover a NODE_OPTIONS test filter set or cleared after the gate ran", (context) => {
  const filter = { ["NODE_OPTIONS"]: "--test-name-pattern=^none$" };
  /** @type {ReadonlyArray<readonly [Readonly<NodeJS.ProcessEnv>, Readonly<NodeJS.ProcessEnv>]>} */
  const changes = [
    [filter, {}],
    [{}, filter],
  ];
  changes.forEach(([during, after]) => {
    const { commitFile, covering, gate } = stampRepository(context);
    commitFile("turbo.json", repositoryTurbo);
    gate({ environment: during });
    assert.notEqual(covering({ environment: during }), undefined);
    assert.equal(covering({ environment: after }), undefined);
  });
});

/** Names outside MAIA_ that decide which tests run, listed by hand after reading the tests and runner configs. */
const selectionVariables = ["NODE_OPTIONS", "PATH"];

// A check of declared names: a variable a test reads but no list names passes.
void test("a stamp binds each MAIA_ switch turbo.json passes through, bar a listed few, and each listed selection variable", (context) => {
  const { commitFile, covering, gate } = stampRepository(context);
  commitFile("turbo.json", repositoryTurbo);
  gate();
  assert.notEqual(covering(), undefined, "the gate's own environment");
  const { globalPassThroughEnv } =
    /** @type {{ globalPassThroughEnv: ReadonlyArray<string> }} */ (
      JSON.parse(repositoryTurbo)
    );
  const names = [
    ...globalPassThroughEnv.filter(
      (name) => name.startsWith("MAIA_") && !unboundOnPurpose.has(name),
    ),
    ...selectionVariables,
  ];
  assert.deepEqual(
    names.filter(
      (name) => covering({ environment: { [name]: "1" } }) !== undefined,
    ),
    [],
    "add each of these to the globalEnv, or the env of the task whose tests read it, in turbo.json",
  );
});

void test("reads the hashed variables from the pushed commit's turbo.json", (context) => {
  const { commitFile, covering, gate, head } = stampRepository(context);
  const stamped = gate().stamp;
  assert.notEqual(stamped, undefined, "the fixture's gate stamped the tree");
  commitFile(
    "turbo.json",
    JSON.stringify({
      ...turboSettings,
      globalEnv: [...turboSettings.globalEnv, "STAMP_EXTRA"],
    }),
  );
  assert.deepEqual(
    covering({ environment: { ["STAMP_EXTRA"]: "set" }, sha: head }),
    stamped,
    "the checked-out turbo.json hashes a variable the pushed commit's does not",
  );
});

void test("records and covers nothing without a readable turbo.json", (context) => {
  const { commitFile, covering, gate, git } = stampRepository(context);
  const stamped = gate().stamp;
  assert.notEqual(stamped, undefined, "the fixture's gate stamped the tree");
  commitFile("turbo.json", "{ not json");
  assert.equal(gate().stamp, undefined, "an unreadable file");
  assert.equal(covering(), undefined);
  git(["rm", "--quiet", "turbo.json"]);
  git(["commit", "--quiet", "--message", "drop turbo.json"]);
  assert.equal(gate().stamp, undefined, "no file");
  assert.equal(covering(), undefined);
});

void test("keeps the stamp in the worktree's Git directory", (context) => {
  const { covering, gate, git, root, stored } = stampRepository(context);
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "maia-gate-other-")));
  context.after(() => {
    rmSync(parent, { force: true, recursive: true });
  });
  const other = join(parent, "other");
  git(["worktree", "add", "--quiet", "--detach", other, "HEAD"]);
  gate();
  assert.equal(dirname(stored()).startsWith(join(root, ".git")), true);
  assert.equal(existsSync(stored()), true);
  assert.equal(git(["status", "--porcelain"]), "", "the tree stays clean");
  assert.notEqual(covering(), undefined);
  assert.equal(
    covering({ root: other }),
    undefined,
    "the other worktree's tree is the same, its Git directory is not",
  );
});

void test("keeps the latest stamp of the worktree", (context) => {
  const { commitFile, covering, gate, head } = stampRepository(context);
  gate();
  commitFile("next");
  gate({ now: start + 1 });
  const later = { now: start + 1 };
  assert.notEqual(covering(later), undefined, "the tree of the latest gate");
  assert.equal(covering({ ...later, sha: head }), undefined, "an earlier tree");
});

void test("keeps the gate's result when the stamp file takes no write", (context) => {
  const { covering, gate, stored } = stampRepository(context);
  mkdirSync(stored());
  const result = gate();
  assert.equal(result.code, 0);
  assert.equal(result.stamp, undefined, "no stamp the file does not hold");
  assert.equal(covering(), undefined);
});

void test("treats an unreadable stamp file as no stamp and replaces it", (context) => {
  const { covering, gate, stored } = stampRepository(context);
  writeFileSync(stored(), "{ not a stamp");
  assert.equal(covering(), undefined);
  assert.notEqual(gate().stamp, undefined);
  assert.notEqual(covering(), undefined);
});
