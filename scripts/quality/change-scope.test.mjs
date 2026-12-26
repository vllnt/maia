import assert from "node:assert/strict";
import console from "node:console";
import {
  appendFileSync,
  existsSync,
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
import { URL } from "node:url";

import { repositoryRoot } from "../dev/environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../lib/testing/git-fixture-environment.mjs";

import {
  baseVariable,
  classifyChanges,
  commitsCovered,
  filteredTurboArguments,
  findGreenBase,
  findTestedTree,
  isDocumentationPath,
  listWorkspacePackages,
  mainBackstop,
  matchesRootInput,
  mergeGroupBaseVariable,
  parseScopeArguments,
  parseScopeLists,
  planForPaths,
  readRootInputs,
  readScriptReach,
  repositoryFileGlobs,
  resolveChangeScope,
  runBaseMode,
  runChangeScope,
  runGit,
  runTestedMode,
  scopedTurboArguments,
  scopeForPaths,
  selectPackages,
  unknownScopeVariable,
  withListedPaths,
} from "./change-scope.mjs";
import { planGate } from "./gate/check-changed.mjs";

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
  assert.equal(
    classify(["README.md", "docs/contributing/development.mdx"]).kind,
    "none",
  );
  assert.equal(classify([]).kind, "none");
});

void test("Markdown that no task reads or ships selects no package", () => {
  const documentation = [
    "apps/README.md",
    "scripts/release/notices/README.md",
    ".github/README.md",
    "packages/protocol/AGENTS.md",
    "packages/protocol/src/session-guard/README.md",
    "apps/client/src/platform/desktop/README.md",
  ];
  assert.deepEqual(classify(documentation), {
    kind: "none",
    reason: "6 changed path(s) touch no package",
  });
});

void test("Markdown that code reads or ships still selects its readers", () => {
  [
    "apps/cli/README.md",
    ".agents/skills/example/SKILL.md",
    "plugins/maia/references/usage.md",
    "scripts/fixtures/maia-core-skills/negative/claims-planned-as-implemented.md",
  ].forEach((path) => {
    assert.notEqual(classify([path]).kind, "none", path);
  });
  const guidance = classify([
    "apps/cli/guidance/maia-orchestration/references/usage.md",
  ]);
  assert.deepEqual(guidance.kind === "packages" ? guidance.names : [], [
    "@maiaos/cli",
    "@maiaos/protocol",
  ]);
});

void test("root configuration, workflows and tooling without a reach select every package", () => {
  [
    "pnpm-lock.yaml",
    "turbo.json",
    "eslint.config.mjs",
    "scripts/lib/process.mjs",
    ".github/workflows/ci.yml",
  ].forEach((path) => {
    const scope = classify(["apps/cli/src/index.ts", path]);
    assert.equal(scope.kind, "all", path);
  });
});

/** @param {ReadonlyArray<string>} changedPaths @param {(path: string) => ReadonlyArray<string>} scriptReach */
const classifyWithReach = (changedPaths, scriptReach) =>
  classifyChanges({ changedPaths, packages, rootInputs, scriptReach });

void test("a script that no package task reaches selects the tooling alone", () => {
  assert.deepEqual(
    classifyWithReach(
      [
        "scripts/quality/documentation-policy.mjs",
        "docs/contributing/development.mdx",
      ],
      () => [],
    ),
    {
      kind: "tooling",
      reason: "2 changed path(s) touch tooling that no package task reaches",
    },
  );
});

/** The CLI's tasks reach the shared test environment and nothing else. @param {string} path */
const reachOfCli = (path) =>
  path === "scripts/lib/test-environment.mjs" ? ["@maiaos/cli"] : [];

void test("a script that a package task reaches selects that package and the tooling", () => {
  assert.deepEqual(
    classifyWithReach(["scripts/lib/test-environment.mjs"], reachOfCli),
    {
      kind: "packages",
      names: ["@maiaos/cli"],
      reason: "1 changed path(s) touch @maiaos/cli and the tooling",
      tooling: true,
    },
  );
  const mixed = classifyWithReach(
    ["apps/client/src/index.ts", "scripts/quality/documentation-policy.mjs"],
    reachOfCli,
  );
  // The web tests take apps/client/src as an input (one-UI count rule).
  assert.deepEqual(mixed.kind === "packages" ? mixed.names : [], [
    "@maiaos/client",
    "@maiaos/web",
  ]);
  assert.equal(mixed.kind === "packages" && mixed.tooling, true);
});

void test("a change to the Node's pairing store or the SDK's shell runs the iOS shell's bridge test", () => {
  const withNode = [
    ...packages,
    { name: "@maiaos/node", path: "services/node" },
    { name: "@maiaos/sdk", path: "packages/sdk" },
  ];
  [
    { owner: "@maiaos/node", path: "services/node/src/pairing/store.ts" },
    {
      owner: "@maiaos/sdk",
      path: "packages/sdk/src/shell/transport/transport.ts",
    },
  ].forEach(({ owner, path }) => {
    const scope = classifyChanges({
      changedPaths: [path],
      packages: withNode,
      rootInputs,
    });
    const names = scope.kind === "packages" ? scope.names : [];
    assert.ok(names.includes("@maiaos/client"), path);
    assert.ok(names.includes(owner), path);
  });
});

void test("a script whose readers are unknown, and any other outside path, stays global", () => {
  assert.equal(
    classify(["scripts/quality/documentation-policy.mjs"]).kind,
    "all",
  );
  [
    "eslint.config.mjs",
    ".github/workflows/ci.yml",
    "plugins/maia/x.json",
  ].forEach((path) => {
    assert.equal(classifyWithReach([path], () => []).kind, "all", path);
  });
});

void test("a repository file that no package task reads selects the tooling alone", () => {
  [
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/dependabot.yml",
    ".github/workflows/canary-update.yml",
    ".gitleaks.toml",
    ".mailmap",
    ".prettierignore",
    "llms.txt",
  ].forEach((path) => {
    assert.equal(classify([path]).kind, "tooling", path);
  });
  assert.deepEqual(classify(["apps/cli/src/index.ts", ".prettierignore"]), {
    kind: "packages",
    names: ["@maiaos/cli"],
    reason: "2 changed path(s) touch @maiaos/cli and the tooling",
    tooling: true,
  });
});

void test("a file with a listed name inside a package belongs to that package", () => {
  [
    "apps/cli/.github/workflows/canary-update.yml",
    "apps/cli/.gitleaks.toml",
    "apps/cli/.mailmap",
    "apps/cli/.prettierignore",
    "apps/cli/llms.txt",
  ].forEach((path) => {
    assert.deepEqual(classify([path]), {
      kind: "packages",
      names: ["@maiaos/cli"],
      reason: "1 changed path(s) touch @maiaos/cli",
    });
  });
});

void test("a repository file outside that list still selects every package", () => {
  [
    ".github/actions/install-pnpm/action.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/new.yml",
    // A release test that the reach rule ties to two packages reads it.
    ".github/workflows/publish.yml",
    ".gitignore",
    ".node-version",
    "docs-site/llms.txt",
    // Third-party and package licenses share its name, so no test can prove who reads it.
    "LICENSE",
    "package.json",
    "pnpm-workspace.yaml",
  ].forEach((path) => {
    assert.equal(classify([".prettierignore", path]).kind, "all", path);
  });
});

/**
 * The package files and scripts that name a repository file. The search takes
 * the last name of the path, so it also sees a path that a file joins from parts.
 * @param {string} glob
 */
const filesNaming = (glob) => {
  const name =
    glob
      .replace(/\/\*\*$/u, "")
      .split("/")
      .at(-1) ?? glob;
  const found = runGit(repositoryRoot, [
    "grep",
    "-lIF",
    "-e",
    name,
    "--",
    "apps",
    "packages",
    "services",
    "scripts",
  ]);
  // Exit 1 is no match.
  assert.equal(found.status <= 1, true, found.stderr);
  return found.stdout.split("\n").filter((path) => path.length > 0);
};

void test("a retained license or provenance notice selects and invalidates the CLI and Node builds that package it", () => {
  const notice = "scripts/release/notices/pi/1.0.0/LICENSE";
  // The build reads it by a joined path, so the turbo input carries it.
  assert.deepEqual(
    rootInputs
      .filter(({ glob }) => matchesRootInput(notice, glob))
      .map(({ packageName }) => packageName),
    ["@maiaos/cli", "@maiaos/node"],
  );
  const workspace = listWorkspacePackages(repositoryRoot, []);
  const scope = classifyChanges({
    changedPaths: [notice],
    packages: workspace,
    rootInputs,
    scriptReach: readScriptReach({
      packages: workspace,
      root: repositoryRoot,
      rootInputs,
    }),
  });
  assert.deepEqual(scope.kind === "packages" ? scope.names : scope, [
    "@maiaos/cli",
    "@maiaos/node",
  ]);
});

void test("no package file, task input or script that a package task reaches names a repository file that selects the tooling alone", () => {
  const reach = readScriptReach({
    packages: listWorkspacePackages(repositoryRoot, []),
    root: repositoryRoot,
    rootInputs,
  });
  assert.notEqual(reach, undefined);
  repositoryFileGlobs.forEach((glob) => {
    // A script that no package task reaches is tooling; this script lists the
    // files. A file inside any of these globs, such as a native program's
    // file, selects the tooling alone itself and reads no package.
    const readers = filesNaming(glob).filter(
      (path) =>
        !repositoryFileGlobs.some((entry) => matchesRootInput(path, entry)) &&
        !isDocumentationPath(path) &&
        !path.startsWith("scripts/quality/change-scope.") &&
        (!path.startsWith("scripts/") || reach?.(path)?.length !== 0),
    );
    assert.deepEqual(readers, [], glob);
    const sample = glob.replace(/\*\*$/u, "file");
    assert.deepEqual(
      rootInputs.filter((input) => matchesRootInput(sample, input.glob)),
      [],
      glob,
    );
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
      include: ["@maiaos/node"],
      mode: "turbo",
      paths: [],
      turboArguments: ["run", "test", "--", "--shard=1/2"],
    },
  );
});

void test("parses named outputs, path plans and the base and tested modes", () => {
  assert.deepEqual(
    parseScopeArguments(["--github-output", "node", "--path", "a/**", "plan"]),
    {
      exclude: [],
      githubOutput: "node",
      include: [],
      mode: "plan",
      paths: ["a/**"],
      turboArguments: [],
    },
  );
  assert.equal(
    parseScopeArguments(["--github-output", "base", "base"]).mode,
    "base",
  );
  assert.equal(
    parseScopeArguments(["--github-output", "tested", "tested"]).mode,
    "tested",
  );
});

void test("rejects incomplete, unknown, unsafe or mixed scope options", () => {
  [
    [],
    ["turbo"],
    ["plan", "x"],
    ["--base", "plan"],
    ["--fast", "x", "plan"],
    ["--github-output", "plan"],
    ["--github-output", "Node", "plan"],
    ["--github-output", "node", "turbo", "run", "test"],
    ["--path", "a/**", "--exclude", "@maiaos/node", "plan"],
    ["--path", "a/**", "turbo", "run", "test"],
    ["--include", "@maiaos/node", "base"],
    ["--base", "main", "base"],
    ["--include", "@maiaos/node", "tested"],
    ["--base", "main", "tested"],
  ]
    .map((arguments_) => () => parseScopeArguments(arguments_))
    .forEach((parse) => {
      assert.throws(parse, /Usage|lowercase output/u);
    });
  assert.throws(
    () => parseScopeArguments(["--include", "../x", "plan"]),
    /package name/u,
  );
});

void test("the tested mode is not a scope run", () => {
  assert.throws(
    () =>
      runChangeScope({
        arguments_: ["tested"],
        environment: {},
        root: repositoryRoot,
      }),
    /Usage/u,
  );
});

void test("a path plan runs on a matching path or unknown changes", () => {
  const globs = ["services/node/native/**", ".github/workflows/ci.yml"];
  assert.equal(
    planForPaths({ paths: ["services/node/native/linux.c"] }, globs).run,
    true,
  );
  assert.equal(
    planForPaths({ paths: [".github/workflows/ci.yml"] }, globs).run,
    true,
  );
  assert.deepEqual(
    planForPaths(
      { paths: ["services/node/src/a.ts", "pnpm-lock.yaml"] },
      globs,
    ),
    {
      reason:
        "none of 2 changed path(s) match services/node/native/**, .github/workflows/ci.yml",
      run: false,
    },
  );
  assert.equal(
    planForPaths({ paths: ["services/node/native/README.md"] }, globs).run,
    false,
  );
  assert.equal(planForPaths({ error: "no base" }, globs).run, true);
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

/** @param {string} root @param {string} [base] */
const pushScope = (root, base) =>
  resolveChangeScope({
    environment: {
      [eventVariable]: "push",
      ...(base === undefined ? {} : { [baseVariable]: base }),
    },
    root,
  });

void test("a push diffs HEAD against the last passing commit", () => {
  const root = createWorkspace();
  try {
    const green = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, "packages/a/index.js", "export {};\n");
    commitAll(root, "change a (its run was cancelled)");
    put(root, "notes.md", "docs\n");
    commitAll(root, "docs");
    assert.deepEqual(pushScope(root, green), {
      kind: "packages",
      names: ["a", "b"],
      reason: "2 changed path(s) touch a",
    });
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    assert.equal(pushScope(root, head).kind, "none");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push without a usable base runs everything", () => {
  const root = createWorkspace();
  try {
    git(root, ["switch", "--quiet", "--create", "side"]);
    put(root, "packages/c/index.js", "export {};\n");
    commitAll(root, "side");
    const side = git(root, ["rev-parse", "HEAD"]).trim();
    git(root, ["switch", "--quiet", "main"]);
    put(root, "packages/a/index.js", "export {};\n");
    commitAll(root, "main");
    /** @type {ReadonlyArray<readonly [string | undefined, RegExp]>} */
    const cases = [
      [undefined, /no earlier passing CI run/u],
      ["", /no earlier passing CI run/u],
      ["0".repeat(40), /not a commit id/u],
      ["main", /not a commit id/u],
      ["f".repeat(40), /not in the fetched history/u],
      [side, /not an ancestor of HEAD/u],
    ];
    cases.forEach(([base, reason]) => {
      const scope = pushScope(root, base);
      assert.equal(scope.kind, "all", String(base));
      assert.match(scope.reason, reason);
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} root @param {string} [base] */
const mergeGroupScope = (root, base) =>
  resolveChangeScope({
    environment: {
      [eventVariable]: "merge_group",
      ...(base === undefined ? {} : { [baseVariable]: base }),
    },
    root,
  });

void test("a merge group diffs HEAD against its base commit", () => {
  const root = createWorkspace();
  try {
    const base = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, "packages/c/index.js", "export {};\n");
    commitAll(root, "first queued change");
    put(root, "packages/a/index.js", "export {};\n");
    commitAll(root, "second queued change");
    assert.deepEqual(mergeGroupScope(root, base), {
      kind: "packages",
      names: ["a", "b", "c"],
      reason: "2 changed path(s) touch a, c",
    });
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    assert.equal(mergeGroupScope(root, head).kind, "none");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a merge group without a usable base runs everything", () => {
  const root = createWorkspace();
  try {
    git(root, ["switch", "--quiet", "--create", "side"]);
    put(root, "packages/c/index.js", "export {};\n");
    commitAll(root, "side");
    const side = git(root, ["rev-parse", "HEAD"]).trim();
    git(root, ["switch", "--quiet", "main"]);
    put(root, "packages/a/index.js", "export {};\n");
    commitAll(root, "main");
    /** @type {ReadonlyArray<readonly [string | undefined, RegExp]>} */
    const cases = [
      [undefined, /merge group has no base commit/u],
      ["", /merge group has no base commit/u],
      ["0".repeat(40), /not a commit id/u],
      ["f".repeat(40), /not in the fetched history/u],
      [side, /not an ancestor of HEAD/u],
    ];
    cases.forEach(([base, reason]) => {
      const scope = mergeGroupScope(root, base);
      assert.equal(scope.kind, "all", String(base));
      assert.match(scope.reason, reason);
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {import("node:test").TestContext} context */
const collectInfo = (context) => {
  /** @type {Array<string>} */
  const messages = [];
  context.mock.method(console, "info", (/** @type {string} */ message) => {
    messages.push(message);
  });
  return messages;
};

void test("a path plan reports its decision to the workflow", (context) => {
  const root = createWorkspace();
  const output = join(root, ".github-output");
  const messages = collectInfo(context);
  try {
    const green = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, "packages/a/native/host.c", "int main(void) { return 0; }\n");
    commitAll(root, "native");
    const plan = (/** @type {string} */ glob) =>
      runChangeScope({
        arguments_: ["--path", glob, "--github-output", "native", "plan"],
        environment: {
          [baseVariable]: green,
          [eventVariable]: "push",
          ["GITHUB_OUTPUT"]: output,
        },
        root,
      });
    assert.equal(plan("packages/a/native/**"), 0);
    assert.equal(plan("packages/b/native/**"), 0);
    assert.equal(readFileSync(output, "utf8"), "native=true\nnative=false\n");
    assert.match(messages.join("\n"), /native: skips \(none of 1 changed/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** The globs a path plan reads, listed or given. @param {ReadonlyArray<string>} arguments_ */
const listedGlobs = (arguments_) =>
  withListedPaths(parseScopeArguments(arguments_)).paths;

void test("a path plan with no --path reads its globs by output name from the lists file", () => {
  assert.ok(
    listedGlobs(["--github-output", "native", "plan"]).includes("crates/**"),
  );
  assert.ok(
    listedGlobs(["--github-output", "cli", "plan"]).includes("apps/cli/**"),
  );
  assert.deepEqual(
    listedGlobs(["--include", "a", "--github-output", "journey", "plan"]),
    parseScopeLists(
      readFileSync(
        join(repositoryRoot, "scripts/quality/change-scope-paths.json"),
        "utf8",
      ),
    ).journey,
  );
  assert.deepEqual(listedGlobs(["--github-output", "packages", "plan"]), []);
  assert.deepEqual(listedGlobs(["--github-output", "constructor", "plan"]), []);
  assert.deepEqual(listedGlobs(["plan"]), []);
});

void test("a --path replaces the listed globs, and a lookup or turbo run reads none", () => {
  assert.deepEqual(
    listedGlobs(["--path", "a/**", "--github-output", "native", "plan"]),
    ["a/**"],
  );
  assert.deepEqual(listedGlobs(["--github-output", "base", "base"]), []);
  assert.deepEqual(listedGlobs(["--github-output", "tested", "tested"]), []);
  assert.deepEqual(listedGlobs(["turbo", "run", "test"]), []);
});

void test("a listed output refuses a package exclusion", () => {
  assert.throws(
    () =>
      withListedPaths(
        parseScopeArguments([
          "--exclude",
          "@maiaos/node",
          "--github-output",
          "native",
          "plan",
        ]),
      ),
    /Usage/u,
  );
});

void test("the lists file must map each output to a list of globs", () => {
  assert.deepEqual(parseScopeLists('{ "a": ["x/**"], "b": [] }'), {
    a: ["x/**"],
    b: [],
  });
  ["[]", '{ "a": "x/**" }', '{ "a": [1] }', "null"].forEach((text) => {
    assert.throws(() => parseScopeLists(text), TypeError, text);
  });
});

void test("a path plan with no --path runs for a change its listed globs match", (context) => {
  const root = createWorkspace();
  const output = join(root, ".github-output");
  collectInfo(context);
  try {
    const green = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, "crates/host/lib.rs", "// edit\n");
    commitAll(root, "native");
    const plan = (/** @type {string} */ name) =>
      runChangeScope({
        arguments_: ["--github-output", name, "plan"],
        environment: {
          [baseVariable]: green,
          [eventVariable]: "push",
          ["GITHUB_OUTPUT"]: output,
        },
        root,
      });
    assert.equal(plan("native"), 0);
    assert.equal(plan("desktop"), 0);
    assert.equal(readFileSync(output, "utf8"), "native=true\ndesktop=false\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** A plan that includes package c and the paths `glob` matches. @param {string} glob */
const journeyPlan = (glob) => [
  "--include",
  "c",
  "--path",
  glob,
  "--github-output",
  "journey",
  "plan",
];

void test("a plan with packages and paths runs when either one selects the change", (context) => {
  const root = createWorkspace();
  const output = join(root, ".github-output");
  const messages = collectInfo(context);
  try {
    const green = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, "packages/a/cases.json", "{}\n");
    commitAll(root, "suite");
    const plan = (/** @type {string} */ glob) =>
      runChangeScope({
        arguments_: journeyPlan(glob),
        environment: {
          [baseVariable]: green,
          [eventVariable]: "push",
          ["GITHUB_OUTPUT"]: output,
        },
        root,
      });
    assert.equal(plan("packages/a/**"), 0);
    assert.equal(plan("packages/b/**"), 0);
    assert.equal(readFileSync(output, "utf8"), "journey=true\njourney=false\n");
    assert.match(messages.join("\n"), /journey: runs \(.*; 1 of 1 changed/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const pushEnvironment = {
  [eventVariable]: "push",
  ["GITHUB_API_URL"]: "https://api.example.invalid",
  ["GITHUB_REF_NAME"]: "main",
  ["GITHUB_REPOSITORY"]: "owner/repo",
  ["GITHUB_SHA"]: "c".repeat(40),
  ["GITHUB_TOKEN"]: "test-token",
  ["GITHUB_WORKFLOW_REF"]:
    "owner/repo/.github/workflows/ci.yml@refs/heads/main",
};

/** A passing push run on main. @param {string} character @param {string} url */
const passingRun = (character, url) => ({
  ["conclusion"]: "success",
  ["event"]: "push",
  ["head_branch"]: "main",
  ["head_sha"]: character.repeat(40),
  ["html_url"]: url,
});

void test("finds the newest passing push run other than the commit under test", async () => {
  /** @type {Array<Readonly<{ token: string; url: string }>>} */
  const requests = [];
  const green = await findGreenBase({
    environment: pushEnvironment,
    fetchJson: (url, token) => {
      requests.push({ token, url: url.href });
      return Promise.resolve({
        ["workflow_runs"]: [
          passingRun("c", "rerun"),
          { ...passingRun("d", "failed"), ["conclusion"]: "failure" },
          { ...passingRun("e", "branch"), ["head_branch"]: "feature" },
          { ...passingRun("f", "pull request"), ["event"]: "pull_request" },
          passingRun("a", "https://run/1"),
          passingRun("b", "https://run/2"),
        ],
      });
    },
  });
  assert.deepEqual(green, { base: "a".repeat(40), url: "https://run/1" });
  assert.deepEqual(requests, [
    {
      token: "test-token",
      url: "https://api.example.invalid/repos/owner/repo/actions/workflows/ci.yml/runs?branch=main&event=push&exclude_pull_requests=true&per_page=10&status=success",
    },
  ]);
});

/** @type {import("./change-scope.mjs").FetchJson} */
const unexpectedRequest = () => Promise.reject(new Error("unexpected request"));

/** @type {ReadonlyArray<readonly [Readonly<NodeJS.ProcessEnv>, import("./change-scope.mjs").FetchJson, RegExp]>} */
const baseFailures = [
  [
    { ...pushEnvironment, [eventVariable]: "pull_request" },
    unexpectedRequest,
    /only pushes/u,
  ],
  [{ ...pushEnvironment, ["GITHUB_TOKEN"]: "" }, unexpectedRequest, /missing/u],
  [
    { ...pushEnvironment, ["GITHUB_WORKFLOW_REF"]: "other/repo/x.yml@main" },
    unexpectedRequest,
    /missing/u,
  ],
  [
    pushEnvironment,
    () => Promise.reject(new Error("HTTP 403")),
    /GitHub API failed: HTTP 403/u,
  ],
  [pushEnvironment, () => Promise.resolve({}), /no earlier passing/u],
  [
    pushEnvironment,
    () => Promise.resolve({ ["workflow_runs"]: [{ ["head_sha"]: "x" }] }),
    /no earlier passing/u,
  ],
];

void test("any base lookup failure leaves the base empty", async () => {
  const results = await Promise.all(
    baseFailures.map(([environment, fetchJson]) =>
      findGreenBase({ environment, fetchJson }),
    ),
  );
  results.forEach((green, index) => {
    assert.match(
      "reason" in green ? green.reason : "",
      baseFailures[index]?.[2] ?? /^$/u,
    );
  });
});

/** A workflow output file in a directory removed after the test. @param {import("node:test").TestContext} context */
const outputFile = (context) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-change-base-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  return join(directory, "output");
};

void test("the base mode writes the base, or an empty one, to the workflow", async (context) => {
  const messages = collectInfo(context);
  const output = outputFile(context);
  const environment = { ...pushEnvironment, ["GITHUB_OUTPUT"]: output };
  const options = parseScopeArguments(["--github-output", "base", "base"]);
  await runBaseMode({
    environment,
    fetchJson: () =>
      Promise.resolve({ ["workflow_runs"]: [passingRun("a", "")] }),
    options,
  });
  await runBaseMode({
    environment,
    fetchJson: () => Promise.reject(new Error("offline")),
    options,
  });
  assert.equal(readFileSync(output, "utf8"), `base=${"a".repeat(40)}\nbase=\n`);
  assert.match(messages.join("\n"), /Change base: none \(the GitHub API/u);
});

/** @param {string} base */
const withMergeGroupBase = (base) => ({ [mergeGroupBaseVariable]: base });

void test("the base mode hands a merge group its base commit without asking GitHub", async (context) => {
  const messages = collectInfo(context);
  const output = outputFile(context);
  const options = parseScopeArguments(["--github-output", "base", "base"]);
  const run = (/** @type {Readonly<Record<string, string>>} */ extra) =>
    runBaseMode({
      environment: {
        ...pushEnvironment,
        [eventVariable]: "merge_group",
        ["GITHUB_OUTPUT"]: output,
        ...extra,
      },
      fetchJson: unexpectedRequest,
      options,
    });
  await run(withMergeGroupBase("a".repeat(40)));
  await Promise.all(
    [{}, ...["", "main", "0".repeat(39)].map(withMergeGroupBase)].map(run),
  );
  assert.equal(
    readFileSync(output, "utf8"),
    `base=${"a".repeat(40)}\nbase=\nbase=\nbase=\nbase=\n`,
  );
  assert.match(messages.join("\n"), /the merge group's base commit\)/u);
  assert.match(
    messages.join("\n"),
    /Change base: none \(MAIA_MERGE_GROUP_BASE/u,
  );
});

/** The pull request head whose CI run recorded the tree. */
const pullRequestHead = "1".repeat(40);

/** A passing pull request run of this CI workflow, from this repository. */
const pullRequestRun = {
  ["conclusion"]: "success",
  ["event"]: "pull_request",
  ["head_repository"]: { ["full_name"]: "owner/repo" },
  ["head_sha"]: pullRequestHead,
  ["html_url"]: "https://run/9",
  ["id"]: 9,
  ["path"]: ".github/workflows/ci.yml",
};

/**
 * The three GitHub answers for a tree that a pull request run tested; `change`
 * replaces one of them. @param {string} tree @param {Readonly<Record<string, unknown>>} [change]
 */
const testedAnswers = (tree, change = {}) => ({
  artifacts: { artifacts: [{ expired: false, name: `tested-tree-${tree}` }] },
  pulls: [{ head: { sha: pullRequestHead } }],
  runs: { ["workflow_runs"]: [pullRequestRun] },
  ...change,
});

/** @param {Readonly<Record<string, unknown>>} change */
const runWith = (change) => ({
  runs: { ["workflow_runs"]: [{ ...pullRequestRun, ...change }] },
});

/** The artifact list of a run. @param {Readonly<Record<string, unknown>>} artifact */
const recordedAs = (artifact) => ({ artifacts: { artifacts: [artifact] } });

/**
 * A GitHub that answers the three lookups from fixed bodies, records each
 * request, and fails the one whose path ends with `failing`.
 * @param {Readonly<{ artifacts: unknown; pulls: unknown; runs: unknown }>} answers @param {string} [failing]
 */
const answerTestedLookups = (answers, failing) => {
  /** @type {Array<Readonly<{ token: string; url: string }>>} */
  const requests = [];
  /** @type {import("./change-scope.mjs").FetchJson} */
  const fetchJson = (url, token) => {
    requests.push({ token, url: `${url.pathname}${url.search}` });
    if (failing !== undefined && url.pathname.endsWith(failing)) {
      return Promise.reject(new Error("HTTP 502"));
    }
    if (url.pathname.endsWith("/pulls")) return Promise.resolve(answers.pulls);
    return Promise.resolve(
      url.pathname.endsWith("/artifacts") ? answers.artifacts : answers.runs,
    );
  };
  return { fetchJson, requests };
};

/** Main after a push: an earlier commit, then the squash commit. */
const createSquashedMain = () => {
  const root = createWorkspace();
  put(root, "packages/c/index.js", "export {};\n");
  commitAll(root, "an earlier commit");
  const parent = git(root, ["rev-parse", "HEAD"]).trim();
  put(root, "packages/a/index.js", "export {};\n");
  commitAll(root, "the squash of a pull request");
  return {
    parent,
    root,
    sha: git(root, ["rev-parse", "HEAD"]).trim(),
    tree: git(root, ["rev-parse", "HEAD^{tree}"]).trim(),
  };
};

/**
 * Runs a check on a squashed main, then removes its repository.
 * @param {(main: Readonly<{ parent: string; root: string; sha: string; tree: string }>) => Promise<void>} check
 */
const onSquashedMain = async (check) => {
  const main = createSquashedMain();
  try {
    await check(main);
  } finally {
    rmSync(main.root, { force: true, recursive: true });
  }
};

/** A push to main whose change base is `base`. @param {string} base */
const pushToMain = (base) => ({
  ...pushEnvironment,
  [baseVariable]: base,
  ["GITHUB_REF"]: "refs/heads/main",
});

/**
 * The tested decision for a push to main whose change base is the parent.
 * @param {Readonly<{ parent: string; root: string }>} main
 * @param {import("./change-scope.mjs").FetchJson} fetchJson
 * @param {Readonly<Record<string, string>>} [change] replaces environment entries
 */
const findOnMain = ({ parent, root }, fetchJson, change = {}) =>
  findTestedTree({
    environment: { ...pushToMain(parent), ...change },
    fetchJson,
    root,
    sleep: () => Promise.resolve(),
  });

/**
 * Each row must come back untested, for the reason it names.
 * @param {ReadonlyArray<readonly [string, unknown, RegExp]>} rows
 * @param {ReadonlyArray<Readonly<{ reason: string; tested: boolean }>>} found
 */
const assertDenied = (rows, found) => {
  found.forEach((result, index) => {
    assert.equal(result.tested, false, rows[index]?.[0]);
    assert.match(result.reason, rows[index]?.[2] ?? /^$/u);
  });
};

/** The three requests that find the run, in order. @param {string} sha @param {string} tree */
const testedRequests = (sha, tree) => [
  {
    token: "test-token",
    url: `/repos/owner/repo/commits/${sha}/pulls?per_page=100`,
  },
  {
    token: "test-token",
    url: `/repos/owner/repo/actions/runs?event=pull_request&head_sha=${pullRequestHead}&per_page=100&status=success`,
  },
  {
    token: "test-token",
    url: `/repos/owner/repo/actions/runs/9/artifacts?name=tested-tree-${tree}&per_page=10`,
  },
];

void test("a push is tested when a passing pull request run of this repository recorded its tree", () =>
  onSquashedMain(async (main) => {
    const { fetchJson, requests } = answerTestedLookups(
      testedAnswers(main.tree),
    );
    assert.deepEqual(await findOnMain(main, fetchJson), {
      reason: "a passing pull request run tested this tree: https://run/9",
      tested: true,
    });
    assert.deepEqual(requests, testedRequests(main.sha, main.tree));
  }));

void test("a push is not tested unless it is a push to main with a change base that is a commit id", () =>
  onSquashedMain(async (main) => {
    /** @type {ReadonlyArray<readonly [string, Readonly<Record<string, string>>, RegExp]>} */
    const rows = [
      ["a pull request", { [eventVariable]: "pull_request" }, /only a push/u],
      ["a merge group", { [eventVariable]: "merge_group" }, /only a push/u],
      ["another branch", { ["GITHUB_REF"]: "refs/heads/x" }, /only a push/u],
      ["a base that is no id", { [baseVariable]: "main" }, /base main is not/u],
      ["no base", { [baseVariable]: "" }, /change base none is not a commit/u],
    ];
    // No row reaches GitHub.
    const found = await Promise.all(
      rows.map(([, change]) => findOnMain(main, unexpectedRequest, change)),
    );
    assertDenied(rows, found);
    const lookups = answerTestedLookups(testedAnswers(main.tree));
    const tested = await findOnMain(main, lookups.fetchJson);
    assert.equal(tested.tested, true);
  }));

void test("a push that merges two parents is not tested, even with the first parent as its base", async () => {
  const root = createWorkspace();
  try {
    git(root, ["switch", "--quiet", "--create", "feature"]);
    put(root, "packages/c/index.js", "export {};\n");
    commitAll(root, "change c");
    git(root, ["switch", "--quiet", "main"]);
    put(root, "packages/b/index.js", "export {};\n");
    commitAll(root, "main moves on");
    git(root, ["merge", "--quiet", "--no-ff", "--no-edit", "feature"]);
    const found = await findOnMain(
      { parent: git(root, ["rev-parse", "HEAD^1"]).trim(), root },
      unexpectedRequest,
    );
    assert.equal(found.tested, false);
    assert.match(found.reason, /has 2 parents/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push of a change to the tooling alone is not tested: only main tests every package after it", async () => {
  const root = createScriptWorkspace();
  try {
    const parent = git(root, ["rev-parse", "HEAD"]).trim();
    appendFileSync(join(root, "scripts/quality/policy.mjs"), "// edit\n");
    commitAll(root, "the squash of a change to the tooling alone");
    // The pull request run tested the tooling and no package, so its record
    // of the tree cannot stand in for the push; the lookup is never made.
    const found = await findOnMain({ parent, root }, unexpectedRequest);
    assert.equal(found.tested, false);
    assert.match(found.reason, /a push to main tests every package/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push of a change to a repository file alone is not tested: main tests every package after it", async () => {
  const root = createScriptWorkspace();
  try {
    const parent = git(root, ["rev-parse", "HEAD"]).trim();
    writeFileSync(join(root, ".mailmap"), "A Name <a@example.com>\n");
    commitAll(root, "the squash of a change to a repository file alone");
    // The pull request run tested no package, so its record of the tree
    // cannot stand in for the push; the lookup is never made.
    const found = await findOnMain({ parent, root }, unexpectedRequest);
    assert.equal(found.tested, false);
    assert.match(found.reason, /a push to main tests every package/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const noPassingRun = /no passing pull request run/u;
const noPullRequest = /no pull request is associated/u;

/** @type {ReadonlyArray<readonly [string, (tree: string) => Readonly<Record<string, unknown>>, RegExp]>} */
const unprovenTrees = [
  ["no associated pull request", () => ({ pulls: [] }), noPullRequest],
  ["a body that is no list", () => ({ pulls: {} }), noPullRequest],
  ["no run", () => ({ runs: {} }), noPassingRun],
  ["a failed run", () => runWith({ ["conclusion"]: "failure" }), noPassingRun],
  [
    "a run from a fork",
    () => runWith({ ["head_repository"]: { ["full_name"]: "fork/repo" } }),
    noPassingRun,
  ],
  [
    "a run of another workflow",
    () => runWith({ ["path"]: ".github/workflows/genericity.yml" }),
    noPassingRun,
  ],
  ["a push run", () => runWith({ ["event"]: "push" }), noPassingRun],
  [
    "a run of another head",
    () => runWith({ ["head_sha"]: "2".repeat(40) }),
    noPassingRun,
  ],
  ["a run without an id", () => runWith({ ["id"]: undefined }), noPassingRun],
  [
    "an artifact for another tree",
    () => recordedAs({ expired: false, name: `tested-tree-${"e".repeat(40)}` }),
    noPassingRun,
  ],
  [
    "an expired artifact",
    (tree) => recordedAs({ expired: true, name: `tested-tree-${tree}` }),
    noPassingRun,
  ],
  [
    "an artifact that does not say it expired",
    (tree) => recordedAs({ name: `tested-tree-${tree}` }),
    noPassingRun,
  ],
  ["no artifact", () => ({ artifacts: {} }), noPassingRun],
];

void test("a push is not tested without a live record that a passing pull request run tested its tree", () =>
  onSquashedMain(async (main) => {
    const found = await Promise.all(
      unprovenTrees.map(([, change]) => {
        const answers = testedAnswers(main.tree, change(main.tree));
        return findOnMain(main, answerTestedLookups(answers).fetchJson);
      }),
    );
    assertDenied(unprovenTrees, found);
  }));

void test("a push is not tested when any GitHub lookup fails", () =>
  onSquashedMain(async (main) => {
    const answers = testedAnswers(main.tree);
    const found = await Promise.all(
      ["/pulls", "/runs", "/artifacts"].map((failing) =>
        findOnMain(main, answerTestedLookups(answers, failing).fetchJson),
      ),
    );
    found.forEach((result) => {
      assert.deepEqual(result, {
        reason: "the lookup failed: HTTP 502",
        tested: false,
      });
    });
  }));

void test("the tested mode writes whether the tree was tested to the workflow", (context) =>
  onSquashedMain(async ({ parent, root, tree }) => {
    const messages = collectInfo(context);
    const output = outputFile(context);
    const arguments_ = ["--github-output", "tested", "tested"];
    const options = parseScopeArguments(arguments_);
    const environment = { ...pushToMain(parent), ["GITHUB_OUTPUT"]: output };
    const fetchJson = answerTestedLookups(testedAnswers(tree)).fetchJson;
    await runTestedMode({ environment, fetchJson, options, root });
    await runTestedMode({
      environment: { ...environment, [eventVariable]: "pull_request" },
      fetchJson: unexpectedRequest,
      options,
      root,
    });
    assert.equal(readFileSync(output, "utf8"), "tested=true\ntested=false\n");
    assert.match(
      messages.join("\n"),
      /Tested tree: yes \(a passing pull request run tested this tree: https:\/\/run\/9\); the test jobs are skipped/u,
    );
    assert.match(
      messages.join("\n"),
      /Tested tree: no \(only a push to main can reuse earlier runs' tests\); the test jobs run/u,
    );
  }));

/** The head of the pull request that landed `sha`: another commit id. @param {string} sha */
const pullHeadOf = (sha) =>
  sha.replaceAll(/[0-9a-f]/gu, (digit) =>
    (15 - Number.parseInt(digit, 16)).toString(16),
  );

/** A passing merge group run of this workflow and repository for `sha`. @param {string} sha @param {Readonly<Record<string, unknown>>} [change] */
const mergeGroupRun = (sha, change = {}) => ({
  ["conclusion"]: "success",
  ["event"]: "merge_group",
  ["head_repository"]: { ["full_name"]: "owner/repo" },
  ["head_sha"]: sha,
  ["html_url"]: `https://run/group-${sha.slice(0, 7)}`,
  ["id"]: 7,
  ["path"]: ".github/workflows/ci.yml",
  ...change,
});

/**
 * The pull request side of a fake GitHub: the pull requests of a commit, the
 * runs of a pull request head, and the artifacts of a run. Each commit in
 * `pulls` has a pull request whose passing run recorded its tree.
 * @param {URL} url @param {ReadonlyArray<string>} pulls @param {string | undefined} commit the commit of a pulls lookup
 */
const pullRequestAnswer = (url, pulls, commit) => {
  if (commit !== undefined) {
    return pulls.includes(commit)
      ? [{ head: { sha: pullHeadOf(commit) } }]
      : [];
  }
  if (url.pathname.endsWith("/artifacts")) {
    return {
      artifacts: [{ expired: false, name: url.searchParams.get("name") }],
    };
  }
  const head = url.searchParams.get("head_sha") ?? "";
  const landed = pulls.some((sha) => pullHeadOf(sha) === head);
  return {
    ["workflow_runs"]: landed
      ? [{ ...pullRequestRun, ["head_sha"]: head }]
      : [],
  };
};

/**
 * A GitHub that knows which commits a merge group run vouches for (`groups`
 * holds the run list of each commit; `later` holds the list its second lookup
 * gets, the same one unless given) and which commits a pull request run
 * recorded (`pulls`), and records every request as `path?query`. `failing`
 * names the lookup that rejects: a run event, or "pulls".
 * @typedef {Readonly<{ failing?: string; groups?: Readonly<Record<string, unknown>>; later?: Readonly<Record<string, unknown>>; pulls?: ReadonlyArray<string> }>} KnownRuns
 * @param {KnownRuns} known
 */
const lookupsOfChain = ({
  failing,
  groups = {},
  later = groups,
  pulls = [],
}) => {
  /** @type {Array<string>} */
  const requests = [];
  /** @type {Set<string>} */
  const asked = new Set();
  /** @type {import("./change-scope.mjs").FetchJson} */
  const fetchJson = (url) => {
    requests.push(`${url.pathname}${url.search}`);
    const event = url.searchParams.get("event");
    const commit = /\/commits\/([0-9a-f]{40})\/pulls$/u.exec(url.pathname)?.[1];
    if (failing === (commit === undefined ? event : "pulls")) {
      return Promise.reject(new Error("HTTP 502"));
    }
    const head = url.searchParams.get("head_sha") ?? "";
    if (event !== "merge_group") {
      return Promise.resolve(pullRequestAnswer(url, pulls, commit));
    }
    const runs = (asked.has(head) ? later : groups)[head] ?? [];
    asked.add(head);
    return Promise.resolve({ ["workflow_runs"]: runs });
  };
  return { fetchJson, requests };
};

/**
 * The tested decision for a chain on that GitHub, with its requests and the
 * waits the lookup asked for; no wait is real.
 * @param {Readonly<{ base: string; root: string }>} chain
 * @param {KnownRuns} known
 */
const findWithWaits = async ({ base, root }, known) => {
  /** @type {Array<number>} */
  const waits = [];
  const { fetchJson, requests } = lookupsOfChain(known);
  const found = await findTestedTree({
    environment: pushToMain(base),
    fetchJson,
    root,
    sleep: (milliseconds) => {
      waits.push(milliseconds);
      return Promise.resolve();
    },
  });
  return { found, requests, waits };
};

/** @typedef {Readonly<{ parent: string; sha: string; tree: string }>} Landed */

/** @param {ReadonlyArray<Landed>} commits @param {number} index */
const commitAt = (commits, index) => {
  const commit = commits[index];
  if (commit === undefined) throw new RangeError(`no commit ${String(index)}`);
  return commit;
};

/**
 * Lands `count` commits on the workspace, one after another: each adds a file
 * to package c, so none is a change to the tooling.
 * @param {string} root @param {number} count @returns {ReadonlyArray<Landed>}
 */
const landOnPackageC = (root, count) =>
  Array.from({ length: count }, () => {
    const parent = git(root, ["rev-parse", "HEAD"]).trim();
    put(root, `packages/c/change-${parent.slice(0, 7)}.js`, "export {};\n");
    commitAll(root, `change on ${parent.slice(0, 7)}`);
    return {
      parent,
      sha: git(root, ["rev-parse", "HEAD"]).trim(),
      tree: git(root, ["rev-parse", "HEAD^{tree}"]).trim(),
    };
  });

/**
 * Runs a check on main after a burst of merges: a green base and `count`
 * commits on top of it, then removes the repository.
 * @param {number} count
 * @param {(chain: Readonly<{ base: string; commits: ReadonlyArray<Landed>; root: string }>) => Promise<void>} check
 */
const onChain = async (count, check) => {
  const root = createWorkspace();
  try {
    const base = git(root, ["rev-parse", "HEAD"]).trim();
    await check({ base, commits: landOnPackageC(root, count), root });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** The runs a merge group left for each commit. @param {ReadonlyArray<Landed>} commits */
const groupRunsOf = (commits) =>
  Object.fromEntries(commits.map(({ sha }) => [sha, [mergeGroupRun(sha)]]));

/**
 * The lookups of a commit no pull request tied: the pulls, then the group
 * runs, asked `groupLookups` times. @param {string} sha @param {number} [groupLookups]
 */
const lookupsOf = (sha, groupLookups = 1) => [
  `/repos/owner/repo/commits/${sha}/pulls?per_page=100`,
  ...Array.from(
    { length: groupLookups },
    () =>
      `/repos/owner/repo/actions/runs?event=merge_group&head_sha=${sha}&per_page=100`,
  ),
];

void test("a push is tested when a passing merge group run vouches for its one commit", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const { fetchJson, requests } = lookupsOfChain({
      groups: groupRunsOf(commits),
    });
    assert.deepEqual(await findOnMain({ parent: base, root }, fetchJson), {
      reason: `a passing merge group run tested this commit: https://run/group-${sha.slice(0, 7)}`,
      tested: true,
    });
    assert.deepEqual(requests, lookupsOf(sha));
  }));

void test("a push of three commits is tested when a merge group run vouches for each, oldest first", () =>
  onChain(3, async ({ base, commits, root }) => {
    const { fetchJson, requests } = lookupsOfChain({
      groups: groupRunsOf(commits),
    });
    const found = await findOnMain({ parent: base, root }, fetchJson);
    assert.equal(found.tested, true);
    assert.equal(found.reason.split("; ").length, 3);
    assert.deepEqual(
      requests,
      commits.flatMap(({ sha }) => lookupsOf(sha)),
    );
  }));

void test("a push is not tested while any commit since the base has no run to vouch for it, and the lookups stop there", () =>
  onChain(3, async ({ base, commits, root }) => {
    const first = commitAt(commits, 0);
    const middle = commitAt(commits, 1);
    const { fetchJson, requests } = lookupsOfChain({
      groups: groupRunsOf([first, commitAt(commits, 2)]),
    });
    const found = await findOnMain({ parent: base, root }, fetchJson);
    assert.equal(found.tested, false);
    assert.match(
      found.reason,
      new RegExp(`commit ${middle.sha.slice(0, 12)}:`, "u"),
    );
    assert.match(found.reason, /no passing merge group run/u);
    assert.match(found.reason, /no pull request is associated/u);
    assert.deepEqual(requests, [
      ...lookupsOf(first.sha),
      ...lookupsOf(middle.sha, 2),
    ]);
  }));

void test("a red parent keeps the push untested: its own change being tested is not enough", () =>
  onChain(2, async ({ base, commits, root }) => {
    const parent = commitAt(commits, 0);
    const { fetchJson } = lookupsOfChain({
      groups: groupRunsOf([commitAt(commits, 1)]),
    });
    const found = await findOnMain({ parent: base, root }, fetchJson);
    assert.equal(found.tested, false);
    assert.match(
      found.reason,
      new RegExp(`commit ${parent.sha.slice(0, 12)}:`, "u"),
    );
  }));

void test("a chain may mix a merge group run with a pull request run that recorded the tree", () =>
  onChain(3, async ({ base, commits, root }) => {
    const { fetchJson } = lookupsOfChain({
      groups: groupRunsOf([commitAt(commits, 0), commitAt(commits, 2)]),
      pulls: [commitAt(commits, 1).sha],
    });
    const found = await findOnMain({ parent: base, root }, fetchJson);
    assert.equal(found.tested, true);
    assert.match(found.reason, /a passing merge group run tested this commit/u);
    assert.match(found.reason, /a passing pull request run tested this tree/u);
  }));

void test("a change to the tooling alone anywhere in the chain keeps the push untested", async () => {
  const root = createScriptWorkspace();
  try {
    const base = git(root, ["rev-parse", "HEAD"]).trim();
    const before = landOnPackageC(root, 1);
    appendFileSync(join(root, "scripts/quality/policy.mjs"), "// edit\n");
    commitAll(root, "a change to the tooling alone");
    const tooling = git(root, ["rev-parse", "HEAD"]).trim();
    const after = landOnPackageC(root, 1);
    const { fetchJson, requests } = lookupsOfChain({
      groups: groupRunsOf([...before, ...after]),
    });
    const found = await findOnMain({ parent: base, root }, fetchJson);
    assert.equal(found.tested, false);
    assert.match(
      found.reason,
      new RegExp(`commit ${tooling.slice(0, 12)}`, "u"),
    );
    assert.match(found.reason, /a push to main tests every package/u);
    // The lookups end at the tooling commit, after the commit before it.
    assert.deepEqual(
      requests,
      before.flatMap(({ sha }) => lookupsOf(sha)),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push of more than 20 commits is not tested, and no lookup is made", () =>
  onChain(21, async ({ base, commits, root }) => {
    const found = await findOnMain({ parent: base, root }, unexpectedRequest);
    assert.equal(found.tested, false);
    assert.match(found.reason, /more than 20 commits/u);
    const edge = await findOnMain(
      { parent: commitAt(commits, 0).sha, root },
      lookupsOfChain({ groups: groupRunsOf(commits) }).fetchJson,
    );
    assert.equal(
      edge.tested,
      true,
      "20 commits are the most that can be tested",
    );
  }));

void test("a merge commit anywhere in the chain keeps the push untested, and no lookup is made", async () => {
  const root = createWorkspace();
  try {
    const base = git(root, ["rev-parse", "HEAD"]).trim();
    git(root, ["switch", "--quiet", "--create", "feature"]);
    put(root, "packages/c/feature.js", "export {};\n");
    commitAll(root, "feature");
    git(root, ["switch", "--quiet", "main"]);
    landOnPackageC(root, 1);
    git(root, ["merge", "--quiet", "--no-ff", "--no-edit", "feature"]);
    const merge = git(root, ["rev-parse", "HEAD"]).trim();
    landOnPackageC(root, 1);
    const found = await findOnMain({ parent: base, root }, unexpectedRequest);
    assert.equal(found.tested, false);
    assert.match(
      found.reason,
      new RegExp(`commit ${merge.slice(0, 12)} has 2 parents`, "u"),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push is not tested when the base is empty, no commit id, unknown, not an ancestor or HEAD itself", async () => {
  const root = createWorkspace();
  try {
    git(root, ["switch", "--quiet", "--create", "elsewhere"]);
    put(root, "packages/c/elsewhere.js", "export {};\n");
    commitAll(root, "elsewhere");
    const elsewhere = git(root, ["rev-parse", "HEAD"]).trim();
    git(root, ["switch", "--quiet", "main"]);
    landOnPackageC(root, 1);
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    /** @type {ReadonlyArray<readonly [string, string, RegExp]>} */
    const rows = [
      ["empty", "", /change base none is not a commit id/u],
      ["no commit id", "main", /change base main is not a commit id/u],
      ["unknown", "9".repeat(40), /is not an ancestor of HEAD/u],
      ["another branch", elsewhere, /is not an ancestor of HEAD/u],
      ["HEAD itself", head, /no commit after the change base/u],
    ];
    const found = await Promise.all(
      rows.map(([, base]) =>
        findOnMain({ parent: base, root }, unexpectedRequest),
      ),
    );
    assertDenied(rows, found);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const noGroupRun = /no passing merge group run/u;

/** @type {ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, RegExp]>} */
const unprovenGroupRuns = [
  [
    "a fork",
    { ["head_repository"]: { ["full_name"]: "fork/repo" } },
    noGroupRun,
  ],
  [
    "another workflow",
    { ["path"]: ".github/workflows/genericity.yml" },
    noGroupRun,
  ],
  ["another commit", { ["head_sha"]: "2".repeat(40) }, noGroupRun],
  ["a failed run", { ["conclusion"]: "failure" }, noGroupRun],
  ["a cancelled run", { ["conclusion"]: "cancelled" }, noGroupRun],
  // The listing names no status, so it holds the runs that have not ended.
  ["a run that has not ended", { ["conclusion"]: undefined }, noGroupRun],
  ["a pull request run", { ["event"]: "pull_request" }, noGroupRun],
  ["a push run", { ["event"]: "push" }, noGroupRun],
];

void test("a merge group run of another repository, workflow, commit, event or outcome vouches for nothing, however often it is listed", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const found = await Promise.all(
      unprovenGroupRuns.map(([, change]) =>
        findWithWaits(
          { base, root },
          { groups: { [sha]: [mergeGroupRun(sha, change)] } },
        ),
      ),
    );
    assertDenied(
      unprovenGroupRuns,
      found.map((result) => result.found),
    );
    found.forEach(({ requests }) => {
      assert.deepEqual(requests, lookupsOf(sha, 2));
    });
  }));

void test("the merge group lookup asks for every run of the commit and leaves the outcome to its own check", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const { requests } = await findWithWaits(
      { base, root },
      { groups: groupRunsOf(commits) },
    );
    const lookup = new URL(
      requests.at(-1) ?? "",
      "https://api.example.invalid",
    );
    assert.deepEqual(
      [...lookup.searchParams.keys()],
      ["event", "head_sha", "per_page"],
      "no status filter",
    );
    assert.equal(lookup.searchParams.get("head_sha"), sha);
  }));

void test("a passing merge group run is found among the runs that did not pass, in one lookup", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const others = [
      { ["conclusion"]: undefined },
      { ["conclusion"]: "failure" },
      { ["conclusion"]: "cancelled" },
      { ["path"]: ".github/workflows/genericity.yml" },
    ].map((change) => mergeGroupRun(sha, { ...change, ["html_url"]: "other" }));
    const { found, requests, waits } = await findWithWaits(
      { base, root },
      { groups: { [sha]: [...others, mergeGroupRun(sha)] } },
    );
    assert.deepEqual(found, {
      reason: `a passing merge group run tested this commit: https://run/group-${sha.slice(0, 7)}`,
      tested: true,
    });
    assert.deepEqual(requests, lookupsOf(sha));
    assert.deepEqual(waits, []);
  }));

void test("a merge group run the first lookup does not list is found by the second, 10 seconds later", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const { found, requests, waits } = await findWithWaits(
      { base, root },
      { groups: {}, later: groupRunsOf(commits) },
    );
    assert.deepEqual(found, {
      reason: `a passing merge group run tested this commit: https://run/group-${sha.slice(0, 7)}`,
      tested: true,
    });
    assert.deepEqual(requests, lookupsOf(sha, 2));
    assert.deepEqual(waits, [10_000]);
  }));

void test("a commit that two lookups list no passing merge group run for is not tested, and the reason counts what the second listed", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const short = sha.slice(0, 12);
    const none = await findWithWaits({ base, root }, {});
    assert.deepEqual(none.found, {
      reason: `commit ${short}: no passing merge group run: the listing held 0 of this workflow's runs (asked twice); no pull request is associated with the commit`,
      tested: false,
    });
    assert.deepEqual(none.requests, lookupsOf(sha, 2));
    assert.deepEqual(none.waits, [10_000]);
    const failed = await findWithWaits(
      { base, root },
      {
        groups: { [sha]: [mergeGroupRun(sha, { ["conclusion"]: "failure" })] },
      },
    );
    assert.match(failed.found.reason, /held 1 of this workflow's runs/u);
  }));

void test("a failed merge group request is not asked again, and an answer without a run list is: both run the tests and say the lookup failed", () =>
  onChain(1, async ({ base, commits, root }) => {
    const { sha } = commitAt(commits, 0);
    const short = sha.slice(0, 12);
    const rejected = await findWithWaits(
      { base, root },
      { failing: "merge_group", groups: groupRunsOf(commits) },
    );
    assert.deepEqual(rejected.found, {
      reason: "the lookup failed: HTTP 502",
      tested: false,
    });
    assert.deepEqual(rejected.requests, lookupsOf(sha));
    assert.deepEqual(rejected.waits, []);
    const malformed = await findWithWaits(
      { base, root },
      { groups: { [sha]: "no list" } },
    );
    assert.deepEqual(malformed.found, {
      reason: `commit ${short}: the merge group lookup failed: the answer holds no run list (asked twice); no pull request is associated with the commit`,
      tested: false,
    });
    assert.deepEqual(malformed.requests, lookupsOf(sha, 2));
    // A list after an answer without one counts like any second answer.
    const recovered = await findWithWaits(
      { base, root },
      { groups: { [sha]: "no list" }, later: groupRunsOf(commits) },
    );
    assert.equal(recovered.found.tested, true);
  }));

void test("a push is not tested when a lookup of the chain fails", () =>
  onChain(2, async ({ base, commits, root }) => {
    // The pull request lookup runs first and vouches for what it finds, so
    // the merge group lookup runs for commits that no pull request tied.
    const tied = commits.map(({ sha }) => sha);
    /** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} */
    const rows = [
      ["merge_group", []],
      ["pull_request", tied],
      ["pulls", []],
    ];
    const found = await Promise.all(
      rows.map(([failing, pulls]) =>
        findOnMain(
          { parent: base, root },
          lookupsOfChain({ failing, groups: groupRunsOf(commits), pulls })
            .fetchJson,
        ),
      ),
    );
    found.forEach((result) => {
      assert.deepEqual(result, {
        reason: "the lookup failed: HTTP 502",
        tested: false,
      });
    });
  }));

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

/**
 * The fixture workspace with probe tasks that append their package's name to
 * `log`, so a test reads which packages Turbo ran; `failing` names a package
 * whose probe exits 3.
 * @param {string} log @param {string} [failing]
 */
const createProbeWorkspace = (log, failing = "") => {
  const root = createWorkspace();
  ["a", "b", "c"].forEach((name) => {
    const exit = name === failing ? "; process.exit(3)" : "";
    put(
      root,
      `packages/${name}/package.json`,
      JSON.stringify({
        dependencies: name === "b" ? { a: "workspace:*" } : {},
        name,
        scripts: {
          probe: `node -e "require('node:fs').appendFileSync('${log}', '${name}.')${exit}"`,
        },
        version: "0.0.0",
      }),
    );
  });
  // The probes need no dependency but Node's built-ins. Without this, each
  // probe task Turbo starts in parallel runs pnpm's dependency check, whose
  // installs race on the fixture's lockfile and fail a probe now and then.
  put(
    root,
    "pnpm-workspace.yaml",
    "packages:\n  - packages/*\nverifyDepsBeforeRun: false\n",
  );
  commitAll(root, "probe");
  return root;
};

/**
 * Runs `change-scope.mjs --base main <options> turbo run probe` in a probe
 * workspace and returns its exit code and the packages that ran, sorted.
 * @param {Readonly<{ change?: string; environment: Readonly<NodeJS.ProcessEnv>; failing?: string; options: ReadonlyArray<string> }>} input
 */
const probeRun = ({ change, environment, failing, options }) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-probe-log-"));
  const log = join(directory, "ran");
  const root = createProbeWorkspace(log, failing);
  try {
    if (change !== undefined) put(root, change, "export {};\n");
    const status = runChangeScope({
      arguments_: ["--base", "main", ...options, "turbo", "run", "probe"],
      environment,
      root,
    });
    const ran = existsSync(log) ? readFileSync(log, "utf8") : "";
    return { ran: ran.split(".").filter(Boolean).toSorted(), status };
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("an unknown scope runs Turbo for exactly the packages the options allow, with nothing changed", (context) => {
  const messages = collectInfo(context);
  const unknown = { [unknownScopeVariable]: "true" };
  assert.deepEqual(probeRun({ environment: unknown, options: [] }), {
    ran: ["a", "b", "c"],
    status: 0,
  });
  assert.deepEqual(
    probeRun({ environment: unknown, options: ["--exclude", "c"] }),
    { ran: ["a", "b"], status: 0 },
  );
  assert.deepEqual(
    probeRun({ environment: unknown, options: ["--include", "c"] }),
    { ran: ["c"], status: 0 },
  );
  assert.doesNotMatch(messages.join("\n"), /Skipping turbo/u);
  assert.match(
    messages.join("\n"),
    /every package \(the scope job did not succeed\)/u,
  );
});

void test("a known scope runs no task for an empty diff and the changed package alone for a change", (context) => {
  collectInfo(context);
  [{}, { [unknownScopeVariable]: "false" }].forEach((environment) => {
    assert.deepEqual(probeRun({ environment, options: [] }), {
      ran: [],
      status: 0,
    });
    assert.deepEqual(
      probeRun({ change: "packages/c/index.js", environment, options: [] }),
      { ran: ["c"], status: 0 },
    );
  });
});

void test("a failing package task fails the job, and options that leave no package throw", (context) => {
  collectInfo(context);
  const unknown = { [unknownScopeVariable]: "true" };
  const failed = probeRun({
    environment: unknown,
    failing: "a",
    options: ["--exclude", "c"],
  });
  assert.notEqual(failed.status, 0);
  assert.ok(failed.ran.includes("a"), failed.ran.join(", "));
  assert.throws(
    () => probeRun({ environment: unknown, options: ["--include", "d"] }),
    /turbo run probe: its --include and --exclude options leave no workspace package/u,
  );
});

void test("every package's scope hands Turbo each allowed package, and no package's scope nothing", () => {
  const root = createWorkspace();
  try {
    const options = parseScopeArguments([
      "--exclude",
      "c",
      "turbo",
      "run",
      "probe",
    ]);
    assert.deepEqual(
      scopedTurboArguments({
        options,
        root,
        scope: { kind: "all", reason: "the scope job did not succeed" },
      }),
      ["run", "probe", "--filter=a", "--filter=b"],
    );
    assert.equal(
      scopedTurboArguments({
        options,
        root,
        scope: { kind: "none", reason: "0 changed path(s) touch no package" },
      }),
      undefined,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @type {ReadonlyArray<readonly [string, string]>} */
const scriptFixtureFiles = [
  [
    "turbo.json",
    JSON.stringify({
      tasks: {
        ["c#probe"]: {
          cache: false,
          inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/scripts/inputs/**"],
        },
        probe: { cache: false },
      },
    }),
  ],
  [
    "packages/a/package.json",
    JSON.stringify({
      name: "a",
      scripts: { probe: "node ../../scripts/lib/entry.mjs" },
      version: "0.0.0",
    }),
  ],
  [
    "packages/c/tsconfig.json",
    JSON.stringify({ include: ["../../scripts/shared/*.mjs"] }),
  ],
  ["scripts/lib/entry.mjs", 'import "./deep.mjs";\n'],
  [
    "scripts/lib/deep.mjs",
    'export const schema = new URL("../data/schema.json", import.meta.url);\nexport const load = (name) => import("./plugins/" + name + ".mjs");\n',
  ],
  ["scripts/data/schema.json", "{}\n"],
  ["scripts/inputs/seed.txt", "seed\n"],
  ["scripts/lib/plugins/one.mjs", "export {};\n"],
  ["scripts/lib/unrelated.mjs", "export {};\n"],
  ["scripts/quality/policy.mjs", "export {};\n"],
  ["scripts/shared/util.mjs", "export {};\n"],
];

/**
 * Package a runs scripts/lib/entry.mjs, which loads deep.mjs, which reads a
 * data file and loads a computed plugin name; package c lists scripts/shared
 * in its TypeScript configuration, and turbo.json declares scripts/inputs for
 * c's task. Package b depends on a.
 */
const createScriptWorkspace = () => {
  const root = createWorkspace();
  scriptFixtureFiles.forEach(([path, text]) => {
    put(root, path, text);
  });
  commitAll(root, "scripts");
  return root;
};

/** Appends to each path, plans the change against main, and commits it so the next change starts clean. @param {string} root @param {ReadonlyArray<string>} paths */
const scopeOfEdits = (root, paths) => {
  paths.forEach((path) => {
    appendFileSync(join(root, path), "// edit\n");
  });
  const scope = resolveChangeScope({ base: "main", environment: {}, root });
  commitAll(root, `edit ${paths.join(" ")}`);
  return scope;
};

void test("a script no package task reaches selects the tooling alone", () => {
  const root = createScriptWorkspace();
  try {
    assert.deepEqual(
      scopeOfEdits(root, [
        "scripts/quality/policy.mjs",
        "scripts/lib/unrelated.mjs",
        "notes.md",
      ]),
      {
        kind: "tooling",
        reason: "3 changed path(s) touch tooling that no package task reaches",
      },
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} */
const reachedScripts = [
  // a's manifest script runs it; b depends on a
  ["scripts/lib/entry.mjs", ["a", "b"]],
  // the entry imports it
  ["scripts/lib/deep.mjs", ["a", "b"]],
  // deep.mjs loads a computed name from that directory
  ["scripts/lib/plugins/one.mjs", ["a", "b"]],
  // deep.mjs reads it by a relative URL
  ["scripts/data/schema.json", ["a", "b"]],
  // c's TypeScript configuration lists the directory
  ["scripts/shared/util.mjs", ["c"]],
  // turbo.json declares it as an input of c's task
  ["scripts/inputs/seed.txt", ["c"]],
];

void test("a script a package task reaches selects its packages, their dependents and the tooling", () => {
  const root = createScriptWorkspace();
  try {
    reachedScripts.forEach(([path, names]) => {
      const scope = scopeOfEdits(root, [path]);
      assert.deepEqual(
        scope.kind === "packages" ? [scope.names, scope.tooling] : [scope.kind],
        [names, true],
        path,
      );
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a deleted or renamed script stays global: its readers can no longer be traced", () => {
  const root = createScriptWorkspace();
  try {
    // entry.mjs imports deep.mjs; no package names deep.mjs itself.
    rmSync(join(root, "scripts/lib/deep.mjs"));
    const deleted = resolveChangeScope({ base: "main", environment: {}, root });
    assert.equal(deleted.kind, "all");
    assert.match(deleted.reason, /left the file list/u);
    commitAll(root, "delete deep");
    rmSync(join(root, "scripts/lib/unrelated.mjs"));
    assert.equal(
      resolveChangeScope({ base: "main", environment: {}, root }).kind,
      "all",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a brace glob in a package configuration reaches its scripts", () => {
  const root = createScriptWorkspace();
  try {
    put(
      root,
      "packages/c/tsconfig.json",
      JSON.stringify({ include: ["../../scripts/quality/**/*.{mjs,ts}"] }),
    );
    commitAll(root, "brace glob");
    const scope = scopeOfEdits(root, ["scripts/quality/policy.mjs"]);
    assert.deepEqual(scope.kind === "packages" ? scope.names : [scope.kind], [
      "c",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a push to main tests every package after a change to the tooling alone", () => {
  /** @type {import("./change-scope.mjs").ChangeScope} */
  const tooling = {
    kind: "tooling",
    reason: "1 changed path(s) touch tooling",
  };
  const push = mainBackstop(tooling, { [eventVariable]: "push" });
  assert.equal(push.kind, "all");
  assert.match(push.reason, /a push to main tests every package/u);
  ["pull_request", "merge_group"].forEach((event) => {
    assert.deepEqual(
      mainBackstop(tooling, { [eventVariable]: event }),
      tooling,
      event,
    );
  });
  assert.deepEqual(mainBackstop(tooling, {}), tooling);
  /** @type {import("./change-scope.mjs").ChangeScope} */
  const packagesScope = { kind: "packages", names: ["a"], reason: "x" };
  assert.deepEqual(
    mainBackstop(packagesScope, { [eventVariable]: "push" }),
    packagesScope,
  );
});

void test("a push that covers several commits tests every package when the tooling changed in any of them", () => {
  /** @type {import("./change-scope.mjs").ChangeScope} */
  const mixed = { kind: "packages", names: ["a"], reason: "x", tooling: true };
  const push = { [eventVariable]: "push" };
  // One commit: the change touched a package and the tooling together.
  assert.deepEqual(mainBackstop(mixed, push), mixed);
  // Two commits: one of them may have changed the tooling alone, and no run
  // of its own tested every package after it.
  const several = mainBackstop(mixed, push, 2);
  assert.equal(several.kind, "all");
  assert.match(several.reason, /2 commits/u);
  /** @type {import("./change-scope.mjs").ChangeScope} */
  const packagesOnly = { kind: "packages", names: ["a"], reason: "x" };
  assert.deepEqual(mainBackstop(packagesOnly, push, 2), packagesOnly);
  assert.deepEqual(
    mainBackstop(mixed, { [eventVariable]: "merge_group" }, 2),
    mixed,
  );
});

void test("a push run counts the commits since its change base", async () => {
  await onSquashedMain(({ parent, root }) => {
    const older = git(root, ["rev-parse", `${parent}^`]).trim();
    assert.equal(commitsCovered(root, pushToMain(parent)), 1);
    assert.equal(commitsCovered(root, pushToMain(older)), 2);
    assert.equal(commitsCovered(root, pushToMain("")), 1);
    assert.equal(commitsCovered(root, pushToMain("f".repeat(40))), 1);
    assert.equal(
      commitsCovered(root, {
        [baseVariable]: older,
        [eventVariable]: "merge_group",
      }),
      1,
    );
    return Promise.resolve();
  });
});

void test("a script stays global when Git cannot list the repository files", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-change-scope-nogit-"));
  try {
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
    put(root, "turbo.json", JSON.stringify({ tasks: { probe: {} } }));
    put(root, "packages/a/package.json", manifest("a"));
    const scope = scopeForPaths(root, ["scripts/quality/policy.mjs"]);
    assert.equal(scope.kind, "all");
    assert.match(scope.reason, /outside every workspace package/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** Runs change-scope against the fixture, with the workflow output in a directory of its own. @param {string} root @param {string} output */
const runPlanner =
  (root, output) =>
  /** @param {ReadonlyArray<string>} options */
  (options) =>
    runChangeScope({
      arguments_: ["--base", "main", ...options],
      environment: { ["GITHUB_OUTPUT"]: output },
      root,
    });

void test("a change to the tooling alone runs the unfiltered plan and no package task", (context) => {
  const root = createScriptWorkspace();
  const directory = mkdtempSync(join(tmpdir(), "maia-change-output-"));
  const output = join(directory, "output");
  const messages = collectInfo(context);
  const run = runPlanner(root, output);
  try {
    put(root, "scripts/quality/policy.mjs", "// edit\n");
    assert.equal(run(["--github-output", "packages", "plan"]), 0);
    assert.equal(
      run(["--include", "a", "--github-output", "packages", "plan"]),
      0,
    );
    assert.equal(run(["turbo", "run", "probe"]), 0);
    assert.equal(
      readFileSync(output, "utf8"),
      "packages=true\npackages=false\n",
    );
    assert.match(messages.join("\n"), /packages: runs \(the tooling alone\)/u);
    assert.match(messages.join("\n"), /Skipping turbo run probe/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(directory, { force: true, recursive: true });
  }
});

void test("a script a package task reaches runs the plans of the packages that reach it", () => {
  const root = createScriptWorkspace();
  const directory = mkdtempSync(join(tmpdir(), "maia-change-output-"));
  const output = join(directory, "output");
  const run = runPlanner(root, output);
  try {
    put(root, "scripts/lib/entry.mjs", "// edit\n");
    run(["--include", "a", "--github-output", "node", "plan"]);
    run(["--include", "c", "--github-output", "client", "plan"]);
    assert.equal(readFileSync(output, "utf8"), "node=true\nclient=false\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(directory, { force: true, recursive: true });
  }
});

const documentationIndexPaths = [
  "docs/contributing/development.mdx",
  "docs/contributing/effect.mdx",
  "docs/contributing/source-organization.mdx",
  "docs/operations/coexistence.mdx",
  "llms.txt",
];

const workflowPlanMatrix = [
  ["--github-output", "packages", "plan"],
  ["--include", "a", "--github-output", "node", "plan"],
  ["--include", "c", "--github-output", "web", "plan"],
  [
    "--path",
    "packages/a/native/**",
    "--path",
    "pnpm-lock.yaml",
    "--github-output",
    "native",
    "plan",
  ],
];

/**
 * Runs the CI workflow's package, product and native plans for one diff.
 * @param {string} root
 * @param {Readonly<{ base?: string; environment?: Readonly<NodeJS.ProcessEnv> }>} options
 */
const workflowPlans = (root, { base, environment = {} }) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-workflow-plans-"));
  const output = join(directory, "output");
  const prefix = base === undefined ? [] : ["--base", base];
  const workflowEnvironment = { ...environment, ["GITHUB_OUTPUT"]: output };
  try {
    workflowPlanMatrix.forEach((plan) => {
      assert.equal(
        runChangeScope({
          arguments_: [...prefix, ...plan],
          environment: workflowEnvironment,
          root,
        }),
        0,
      );
    });
    return readFileSync(output, "utf8");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("a documentation and llms.txt diff keeps documentation and tooling gate checks without package builds", () => {
  const scope = classify(documentationIndexPaths);
  assert.deepEqual(scope, {
    kind: "tooling",
    reason: "5 changed path(s) touch tooling that no package task reaches",
  });
  const gateSteps = new Set(
    planGate({
      base: "origin/main",
      changedPaths: documentationIndexPaths,
      environment: {},
      root: repositoryRoot,
      scope,
    }).map(({ name }) => name),
  );
  assert.ok(gateSteps.has("documentation contract"));
  assert.ok(gateSteps.has("tooling tests"));
  assert.ok(!gateSteps.has("packages: lint, typecheck, build, test"));
});

/** Merges a feature branch touching `documentationIndexPaths` into `main` and returns the base commit. @param {string} root */
const mergeDocumentationIndexBranch = (root) => {
  const base = git(root, ["rev-parse", "HEAD"]).trim();
  git(root, ["switch", "--quiet", "--create", "docs-index"]);
  documentationIndexPaths.forEach((path) => {
    put(root, path, "# docs\n");
  });
  commitAll(root, "docs and llms.txt");
  git(root, ["switch", "--quiet", "main"]);
  git(root, ["merge", "--quiet", "--no-ff", "--no-edit", "docs-index"]);
  return base;
};

void test("a documentation and llms.txt pull request skips product plans while main still tests every package", (context) => {
  const root = createWorkspace();
  const messages = collectInfo(context);
  try {
    const base = mergeDocumentationIndexBranch(root);
    const pullRequest = { [eventVariable]: "pull_request" };
    assert.equal(
      workflowPlans(root, { environment: pullRequest }),
      "packages=true\nnode=false\nweb=false\nnative=false\n",
    );
    assert.equal(
      runChangeScope({
        arguments_: ["turbo", "run", "probe"],
        environment: pullRequest,
        root,
      }),
      0,
    );
    assert.match(messages.join("\n"), /Skipping turbo run probe/u);
    assert.equal(
      workflowPlans(root, {
        environment: { [baseVariable]: base, [eventVariable]: "push" },
      }),
      "packages=true\nnode=true\nweb=true\nnative=false\n",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("mixed package, missing-base and lockfile diffs alongside llms.txt preserve package and global scopes", () => {
  const root = createWorkspace();
  const expectedAll = "packages=true\nnode=true\nweb=true\nnative=true\n";
  try {
    [...documentationIndexPaths, "packages/a/index.js"].forEach((path) => {
      put(root, path, "export {};\n");
    });
    assert.deepEqual(
      resolveChangeScope({ base: "main", environment: {}, root }),
      {
        kind: "packages",
        names: ["a", "b"],
        reason: "6 changed path(s) touch a and the tooling",
        tooling: true,
      },
    );
    assert.equal(
      workflowPlans(root, { base: "main" }),
      "packages=true\nnode=true\nweb=false\nnative=false\n",
    );
    assert.equal(workflowPlans(root, { base: "missing" }), expectedAll);
    put(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    assert.equal(workflowPlans(root, { base: "main" }), expectedAll);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("root Cargo workspace, lock, toolchain and Node screen paths select node/global scope cleanly", () => {
  const realPackages = listWorkspacePackages(repositoryRoot, []);
  const classifyReal = (/** @type {ReadonlyArray<string>} */ changedPaths) =>
    classifyChanges({ changedPaths, packages: realPackages, rootInputs });
  [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "crates/maia-screen/src/lib.rs",
  ].forEach((path) => {
    const scope = classifyReal([path]);
    assert.equal(scope.kind, "all", path);
  });
  const nodeOnly = classifyReal([
    "services/node/src/terminal/screen/service.ts",
  ]);
  assert.equal(nodeOnly.kind, "packages");
  assert.deepEqual(nodeOnly.kind === "packages" ? nodeOnly.names : [], [
    "@maiaos/node",
  ]);
});
