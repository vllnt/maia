import assert from "node:assert/strict";
import console from "node:console";
import {
  appendFileSync,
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
  baseVariable,
  classifyChanges,
  filteredTurboArguments,
  findGreenBase,
  mainBackstop,
  matchesRootInput,
  mergeGroupBaseVariable,
  parseScopeArguments,
  planForPaths,
  readRootInputs,
  resolveChangeScope,
  runBaseMode,
  runChangeScope,
  scopeForPaths,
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
  assert.equal(
    classify(["README.md", "docs/contributing/development.mdx"]).kind,
    "none",
  );
  assert.equal(classify([]).kind, "none");
});

void test("Markdown that no task reads or ships selects no package", () => {
  const documentation = [
    "apps/README.md",
    "third-party/README.md",
    ".agents/rules/model-routing.md",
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
  assert.deepEqual(mixed.kind === "packages" ? mixed.names : [], [
    "@maiaos/client",
  ]);
  assert.equal(mixed.kind === "packages" && mixed.tooling, true);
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

void test("parses named outputs, path plans and the base mode", () => {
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
    ["--path", "a/**", "--include", "@maiaos/node", "plan"],
    ["--path", "a/**", "turbo", "run", "test"],
    ["--include", "@maiaos/node", "base"],
    ["--base", "main", "base"],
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
