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
  baseVariable,
  classifyChanges,
  filteredTurboArguments,
  findGreenBase,
  matchesRootInput,
  parseScopeArguments,
  planForPaths,
  readRootInputs,
  resolveChangeScope,
  runBaseMode,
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
    "apps/site/app/example/page.md",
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

void test("root configuration, tooling and workflows select every package", () => {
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

void test("the base mode writes the base, or an empty one, to the workflow", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-change-base-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const messages = collectInfo(context);
  const output = join(directory, "output");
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
