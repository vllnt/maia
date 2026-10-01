import assert from "node:assert/strict";
import console from "node:console";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import {
  classifyChanges,
  filteredTurboArguments,
  matchesRootInput,
  parseScopeArguments,
  readRootInputs,
  resolveChangeScope,
  runChangeScope,
  selectPackages,
} from "./change-scope.mjs";

const eventVariable = "GITHUB_EVENT_NAME";

/** The planner runs Git with the user's configuration; keep it out of fixtures. */
Object.assign(
  process.env,
  Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
);
const packages = [
  { name: "@maiaos/cli", path: "apps/cli" },
  { name: "@maiaos/client", path: "apps/client" },
  { name: "@maiaos/protocol", path: "packages/protocol" },
];
const rootInputs = readRootInputs(
  JSON.parse(readFileSync(join(repositoryRoot, "turbo.json"), "utf8")),
);

/** @param {ReadonlyArray<string>} changedPaths */
const classify = (changedPaths) =>
  classifyChanges({ changedPaths, packages, rootInputs });

void test("attributes package paths to their owning package", () => {
  assert.deepEqual(classify(["apps/cli/src/index.ts", "apps/cli/README.md"]), {
    kind: "packages",
    names: ["@maiaos/cli"],
    reason: "2 changed path(s) touch @maiaos/cli",
  });
});

void test("documentation outside packages selects no package", () => {
  assert.equal(classify(["README.md", "docs/development.md"]).kind, "none");
  assert.equal(classify([]).kind, "none");
});

void test("root configuration, tooling and workflows select every package", () => {
  [
    "pnpm-lock.yaml",
    "turbo.json",
    "eslint.config.mjs",
    "scripts/lib/process.mjs",
    ".github/workflows/ci.yml",
    "third-party/README.md",
    "apps/README.md",
  ].forEach((path) => {
    const scope = classify(["apps/cli/src/index.ts", path]);
    assert.equal(scope.kind, "all", path);
  });
});

void test("a declared root input of another package's task adds that package", () => {
  const scope = classify(["apps/cli/guidance/maia-orchestration/SKILL.md"]);
  assert.deepEqual(scope.kind === "packages" ? scope.names : [], [
    "@maiaos/cli",
    "@maiaos/protocol",
  ]);
});

void test("matches directory inputs including dotfiles, like Turborepo", () => {
  assert.equal(matchesRootInput("a/b/.hidden", "a/b/**"), true);
  assert.equal(matchesRootInput("a/b/c/d.md", "a/b/**"), true);
  assert.equal(matchesRootInput("a/bc/d.md", "a/b/**"), false);
  assert.equal(
    matchesRootInput("packages/x/src/a.ts", "packages/*/src/**"),
    true,
  );
  assert.equal(
    matchesRootInput("eslint.config.mjs", "eslint.config.mjs"),
    true,
  );
});

void test("reads root inputs from the repository Turbo configuration", () => {
  assert.ok(
    rootInputs.some(
      ({ glob, packageName }) =>
        glob === "eslint.config.mjs" && packageName === undefined,
    ),
  );
  assert.ok(
    rootInputs.some(
      ({ glob, packageName }) =>
        glob === "scripts/lib/**" && packageName === "@maiaos/cli",
    ),
  );
  assert.throws(() => readRootInputs({}), /tasks object/u);
});

void test("selects, includes and excludes packages", () => {
  const allNames = ["a", "b", "c"];
  const all = /** @type {const} */ ({ kind: "all", reason: "push" });
  const some = /** @type {const} */ ({
    kind: "packages",
    names: ["a", "b"],
    reason: "change",
  });
  const none = /** @type {const} */ ({ kind: "none", reason: "docs" });
  const empty = { allNames, exclude: [], include: [] };
  assert.deepEqual(selectPackages(all, empty), { all: true });
  assert.deepEqual(selectPackages(all, { ...empty, exclude: ["b"] }), {
    all: false,
    names: ["a", "c"],
  });
  assert.deepEqual(selectPackages(some, { ...empty, include: ["b", "c"] }), {
    all: false,
    names: ["b"],
  });
  assert.deepEqual(selectPackages(none, empty), { all: false, names: [] });
});

void test("inserts filters before Turborepo's pass-through marker", () => {
  const selection = { all: false, names: ["@maiaos/node"] };
  assert.deepEqual(
    filteredTurboArguments(["run", "test", "--", "--shard=1/2"], selection),
    ["run", "test", "--filter=@maiaos/node", "--", "--shard=1/2"],
  );
  assert.deepEqual(filteredTurboArguments(["run", "build"], { all: true }), [
    "run",
    "build",
  ]);
});

void test("parses options up to the plan or turbo word", () => {
  assert.deepEqual(
    parseScopeArguments([
      "--include",
      "@maiaos/node",
      "--base",
      "turbo",
      "turbo",
      "run",
      "test",
      "--",
      "--shard=1/2",
    ]),
    {
      base: "turbo",
      exclude: [],
      githubOutput: false,
      include: ["@maiaos/node"],
      mode: "turbo",
      turboArguments: ["run", "test", "--", "--shard=1/2"],
    },
  );
  assert.deepEqual(parseScopeArguments(["--github-output", "plan"]), {
    exclude: [],
    githubOutput: true,
    include: [],
    mode: "plan",
    turboArguments: [],
  });
});

void test("rejects incomplete, unknown or unsafe scope options", () => {
  [[], ["turbo"], ["plan", "x"], ["--base", "plan"], ["--fast", "x", "plan"]]
    .map((arguments_) => () => parseScopeArguments(arguments_))
    .forEach((parse) => {
      assert.throws(parse, /Usage/u);
    });
  assert.throws(
    () => parseScopeArguments(["--include", "../x", "plan"]),
    /package name/u,
  );
});

/** @param {string} root @param {string} path @param {string} text */
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root });

/** @param {string} root @param {string} message */
const commitAll = (root, message) => {
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--message", message]);
};

/** @param {string} name @param {Readonly<Record<string, string>>} [dependencies] */
const manifest = (name, dependencies = {}) =>
  JSON.stringify({
    dependencies,
    name,
    scripts: { probe: `node -e "console.log('probe ${name}')"` },
    version: "0.0.0",
  });

/** A three-package workspace: b depends on a, c stands alone. */
const createWorkspace = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-change-scope-"));
  put(
    root,
    "package.json",
    JSON.stringify({
      name: "scope-fixture",
      packageManager: "pnpm@11.20.0",
      private: true,
    }),
  );
  put(root, "pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  put(root, ".gitignore", ".turbo/\nnode_modules/\n");
  put(
    root,
    "turbo.json",
    JSON.stringify({ tasks: { probe: { cache: false } } }),
  );
  put(root, "packages/a/package.json", manifest("a"));
  put(root, "packages/b/package.json", manifest("b", { a: "workspace:*" }));
  put(root, "packages/c/package.json", manifest("c"));
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  git(root, ["config", "user.email", "tooling-test@example.invalid"]);
  git(root, ["config", "user.name", "Maia tooling test"]);
  commitAll(root, "base");
  return root;
};

void test("a local base selects changed packages and their dependents", () => {
  const root = createWorkspace();
  try {
    put(root, "packages/a/index.js", "export {};\n");
    assert.deepEqual(
      resolveChangeScope({ base: "main", environment: {}, root }),
      {
        kind: "packages",
        names: ["a", "b"],
        reason: "1 changed path(s) touch a",
      },
    );
    put(root, "notes.md", "docs\n");
    git(root, ["add", "notes.md"]);
    put(root, "packages/c/index.js", "export {};\n");
    const scope = resolveChangeScope({ base: "main", environment: {}, root });
    assert.deepEqual(scope.kind === "packages" ? scope.names : [], [
      "a",
      "b",
      "c",
    ]);
    assert.equal(
      resolveChangeScope({ base: "missing", environment: {}, root }).kind,
      "all",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a pull request diffs its merge commit against the base parent", () => {
  const root = createWorkspace();
  const environment = { [eventVariable]: "pull_request" };
  try {
    assert.equal(resolveChangeScope({ environment, root }).kind, "all");
    git(root, ["switch", "--quiet", "--create", "feature"]);
    put(root, "packages/c/index.js", "export {};\n");
    commitAll(root, "change c");
    git(root, ["switch", "--quiet", "main"]);
    put(root, "packages/b/index.js", "export {};\n");
    commitAll(root, "main moves on");
    git(root, ["merge", "--quiet", "--no-ff", "--no-edit", "feature"]);
    assert.deepEqual(resolveChangeScope({ environment, root }), {
      kind: "packages",
      names: ["c"],
      reason: "1 changed path(s) touch c",
    });
    assert.equal(resolveChangeScope({ environment: {}, root }).kind, "all");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("the turbo mode runs selected packages and skips an empty selection", (context) => {
  const root = createWorkspace();
  /** @type {Array<string>} */
  const messages = [];
  context.mock.method(console, "info", (/** @type {string} */ message) => {
    messages.push(message);
  });
  try {
    put(root, "packages/c/index.js", "export {};\n");
    const run = (/** @type {ReadonlyArray<string>} */ options) =>
      runChangeScope({
        arguments_: ["--base", "main", ...options, "turbo", "run", "probe"],
        environment: {},
        root,
      });
    assert.equal(run(["--include", "a"]), 0);
    assert.match(messages.join("\n"), /Skipping turbo run probe/u);
    assert.equal(run([]), 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
