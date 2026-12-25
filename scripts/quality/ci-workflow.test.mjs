import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { matchesGlob } from "node:path";
import { env } from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse } from "yaml";

import { buildArguments } from "../metrics/collect/index.mjs";
import {
  baselineArtifactName,
  metricsDirectory,
} from "../metrics/history/index.mjs";

import { titleVariable } from "./change-guard.mjs";
import {
  baseVariable,
  changedPathsFor,
  jobScope,
  mergeGroupBaseVariable,
  parseScopeArguments,
  parseScopeLists,
  planForPaths,
  resolveChangeScope,
  runGit,
  scopedTurboArguments,
  unknownScopeVariable,
} from "./change-scope.mjs";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflow = /** @type {Record<string, unknown>} */ (
  parse(readFileSync(`${repositoryRoot}/.github/workflows/ci.yml`, "utf8"))
);
const rootManifest =
  /** @type {{ packageManager: string; scripts: Record<string, string> }} */ (
    JSON.parse(readFileSync(`${repositoryRoot}/package.json`, "utf8"))
  );
const restoreCacheAction =
  "actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const saveCacheAction =
  "actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const exactCacheKey =
  "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-${{ github.sha }}";
const scopeScript = "node scripts/quality/change-scope.mjs";
/** The GitHub-hosted runner every Linux job runs on. */
const hosted = "ubuntu-latest";
/** True for every event but a pull request from a fork. */
const sameRepository =
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository";
const cancelOlderPullRequestRun = "${{ github.event_name == 'pull_request' }}";
/**
 * The base a job that runs change-scope reads: the scope job's, else a merge
 * group's base commit from the event. A job whose scope job did not succeed
 * also gets MAIA_SCOPE_UNKNOWN=true, which takes precedence over the base:
 * the job runs every package.
 */
const pushBase =
  "${{ needs.scope.outputs.base || github.event.merge_group.base_sha }}";
/** The base of the static job's push guard: without the scope job's, the commit before the push. */
const pushGuardBase = "${{ needs.scope.outputs.base || github.event.before }}";
/** "true" in a job whose scope job did not succeed. */
const unknownScope = "${{ needs.scope.result != 'success' }}";
/** Every result a scope job that did not succeed can leave. */
const unknownScopeResults = ["failure", "cancelled", ""];

/** Every CI job, in workflow order. */
const workflowJobs = [
  "scope",
  "static",
  "lint",
  "quality",
  "growth",
  "secret-scan",
  "test",
  "test-node",
  "test-web",
  "web-e2e",
  "native-host-linux",
  "native-host-macos",
  "desktop-native",
  "cli-diff",
  "release-tarballs",
  "metrics",
];
/** The jobs that together run `pnpm check:quality`, on every change. */
const qualityJobs = new Set(["static", "lint", "quality"]);
/** The jobs that read the change on their own: no scope output starts or skips them. */
const unscopedJobs = new Set(["growth", "secret-scan"]);
/** Jobs a reviewer treats as gates: a failed scope job must fail, not skip them. */
const gateJobs = workflowJobs.filter(
  (name) => name !== "scope" && !unscopedJobs.has(name),
);
/** Gates whose failure cancels a pull request run; the metrics comparison ends the run, so it needs no watcher. */
const watchedGates = gateJobs.filter((name) => name !== "metrics");
/** The job that cancels the run when its gate fails, after that gate ends. */
const watcherJobs = watchedGates.map((name) => `cancel-after-${name}`);
/** Jobs that run change-scope and so need the history back to the base. */
const scopedJobs = new Set(["scope", "lint", "quality", "test", "test-web"]);
/** The jobs that run package tests, each from its matrix command. */
const testJobs = ["test", "test-node", "test-web"];
/**
 * Jobs that wait for the scope job's outputs to start them.
 * @type {Readonly<Record<string, string>>}
 */
const gatedJobs = {
  ["cli-diff"]: "cli",
  ["desktop-native"]: "desktop",
  ["native-host-linux"]: "native",
  ["native-host-macos"]: "node",
  ["release-tarballs"]: "node",
  ["test"]: "packages",
  ["test-node"]: "node",
  ["test-web"]: "web",
  ["web-e2e"]: "journey",
};

/**
 * A gated job's condition: it runs unless scope says its output did not
 * change, or that earlier runs already tested the pushed commits.
 */
const gatedCondition = (/** @type {string} */ output) =>
  `\${{ !cancelled() && (needs.scope.result != 'success' || (needs.scope.outputs.${output} != 'false' && needs.scope.outputs.tested != 'true')) }}`;

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

/** Every job name, in workflow order. */
const jobNames = Object.keys(requireRecord(workflow.jobs));

/** @param {string} name */
const workflowJob = (name) => requireRecord(requireRecord(workflow.jobs)[name]);

/** @param {Record<string, unknown>} job */
const workflowSteps = (job) => {
  assert.ok(Array.isArray(job.steps));
  return job.steps.map(requireRecord);
};

/** @param {Record<string, unknown>} job @param {string} name */
const workflowStep = (job, name) => {
  const step = workflowSteps(job).find((candidate) => candidate.name === name);
  assert.ok(step, name);
  return step;
};

/** @param {Record<string, unknown>} job @param {string} name @param {string} action */
const cacheConfiguration = (job, name, action) => {
  const step = workflowStep(job, name);
  assert.equal(step.uses, action);
  return requireRecord(step.with);
};

/** Every step that uses the Actions cache, with its job's name. */
const cacheSteps = () =>
  workflowJobs.flatMap((name) =>
    workflowSteps(workflowJob(name))
      .filter(({ uses }) => String(uses).startsWith("actions/cache"))
      .map((step) => ({ name, step })),
  );

/** The steps that use the Turborepo cache, with their job's name. */
const turboCacheSteps = () =>
  cacheSteps().filter(
    ({ step }) => requireRecord(step.with).path === ".cache/turbo",
  );

/** @param {string} name @returns {ReadonlyArray<Record<string, unknown>>} */
const matrixEntries = (name) => {
  const strategy = requireRecord(workflowJob(name).strategy);
  assert.equal(
    strategy["fail-fast"],
    name === "test-node" ? "${{ github.event_name == 'pull_request' }}" : false,
    name,
  );
  const matrix = requireRecord(strategy.matrix);
  assert.ok(Array.isArray(matrix.include));
  return matrix.include.map(requireRecord);
};

/** The commands a job runs, including matrix commands. @param {string} name */
const jobCommands = (name) => [
  ...workflowSteps(workflowJob(name)).flatMap((step) =>
    typeof step.run === "string" ? [step.run] : [],
  ),
  ...(workflowJob(name).strategy === undefined
    ? []
    : matrixEntries(name).map(({ command }) => String(command))),
];

const scopeStepLines = () =>
  String(workflowStep(workflowJob("scope"), "Decide which jobs run").run)
    .trim()
    .split("\n");

/** The globs of a path plan, from the file `ci.yml` leaves them in. @param {string} output */
const listedGlobs = (output) =>
  new Map(
    Object.entries(
      parseScopeLists(
        readFileSync(
          `${repositoryRoot}/scripts/quality/change-scope-paths.json`,
          "utf8",
        ),
      ),
    ),
  ).get(output) ?? [];

/** Reduces `true`, `false`, `&&`, `||` and parentheses. @param {string} text @returns {boolean} */
const reduceBooleans = (text) => {
  const group = /\(([^()]*)\)/u;
  const inner = group.exec(text)?.[1];
  return inner === undefined
    ? text
        .split("||")
        .some((either) =>
          either.split("&&").every((term) => term.trim() === "true"),
        )
    : reduceBooleans(text.replace(group, String(reduceBooleans(inner))));
};

/**
 * Evaluates `key == 'literal'`, `key != 'literal'` or the same against
 * `true`, `false` (a context value of "true" or "false") or another key of
 * the context.
 * @param {Readonly<Record<string, string>>} context
 * @param {string} comparison
 */
const compare = (context, comparison) => {
  const [key = "", operator, other = ""] = comparison.split(" ");
  const literal = other.startsWith("'") ? other.slice(1, -1) : undefined;
  const value =
    literal ?? (["false", "true"].includes(other) ? other : context[other]);
  return String((context[key] === value) === (operator === "=="));
};

/**
 * Evaluates a job `if` made of `!cancelled()`, `failure()`, `==` and `!=`
 * comparisons of context values with string literals, `&&`, `||` and
 * parentheses. The context's `failure()` key says whether any earlier job
 * failed (false when absent).
 * @param {unknown} condition
 * @param {Readonly<Record<string, string>>} context
 * @param {boolean} cancelled
 */
const evaluateCondition = (condition, context, cancelled) =>
  reduceBooleans(
    String(condition)
      .replace(/^\$\{\{ (.*) \}\}$/u, "$1")
      .replaceAll("!cancelled()", String(!cancelled))
      .replaceAll("failure()", context["failure()"] ?? "false")
      .replaceAll(/[\w.-]+ (?:==|!=) (?:'[^']*'|[\w.]+)/gu, (comparison) =>
        compare(context, comparison),
      ),
  );

/**
 * The context of a pull request event from this repository, or from a fork.
 * @param {boolean} fork
 */
const pullRequestFrom = (fork) => ({
  ["github.event.pull_request.head.repo.full_name"]: fork
    ? "contributor/maia"
    : "owner/maia",
  ["github.event_name"]: "pull_request",
  ["github.repository"]: "owner/maia",
});

/**
 * Whether a gate's `if` lets the job start, given the scope job's result, the
 * output the gate reads and whether the pushed tree was already tested.
 * @param {string} name
 * @param {{ cancelled?: boolean, event?: string, fork?: boolean, result: string, tested?: string, value: string }} state
 */
const gateRuns = (
  name,
  { cancelled = false, event = "push", fork, result, tested = "false", value },
) =>
  evaluateCondition(
    workflowJob(name).if,
    {
      [`needs.scope.outputs.${gatedJobs[name] ?? "packages"}`]: value,
      ["github.event_name"]: event,
      ["needs.scope.outputs.tested"]: tested,
      ["needs.scope.result"]: result,
      ...(fork === undefined ? {} : pullRequestFrom(fork)),
    },
    cancelled,
  );

void test("keeps exact CI triggers, statuses, and obsolete-run cancellation", () => {
  const triggers = requireRecord(workflow.on);
  assert.deepEqual(Object.keys(triggers), [
    "pull_request",
    "push",
    "merge_group",
  ]);
  assert.equal(Reflect.get(triggers, "pull_request") ?? false, false);
  assert.deepEqual(requireRecord(triggers.push), { branches: ["main"] });
  assert.deepEqual(requireRecord(triggers.merge_group), {
    types: ["checks_requested"],
  });

  assert.deepEqual(requireRecord(workflow.permissions), { contents: "read" });
});

void test("keeps the job order, display names and runners", () => {
  assert.deepEqual(jobNames.slice(0, workflowJobs.length), workflowJobs);
  assert.deepEqual(
    workflowJobs.slice(0, 9).map((name) => {
      const job = workflowJob(name);
      return [name, job.name, job["runs-on"]];
    }),
    [
      ["scope", "Decide which jobs run", hosted],
      ["static", "Format and static checks", hosted],
      ["lint", "Lint (${{ matrix.shard }})", hosted],
      ["quality", "Typecheck and build", hosted],
      ["growth", "Growth, secrets, file size and subject", hosted],
      ["secret-scan", "Secrets in the commits of the change", hosted],
      ["test", "Package tests (${{ matrix.shard }})", hosted],
      ["test-node", "Package tests (${{ matrix.shard }})", hosted],
      ["test-web", "Package tests (${{ matrix.shard }})", hosted],
    ],
  );
});

void test("a pull request's newer push cancels its older run; main keeps its running run and the newest waiting one; a merge group keeps every run", () => {
  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], cancelOlderPullRequestRun);
  // Pushes to main share one group (the ref), so the group holds the running
  // run and one waiting run, and a newer push replaces the waiting one. A
  // merge group's group is its own commit, so nothing replaces it.
  assert.equal(
    concurrency.group,
    "ci-${{ github.workflow }}-${{ github.event.pull_request.number || github.event_name == 'push' && github.ref || github.sha }}",
  );
});

/** Every workflow file, parsed. */
const workflowFiles = () => {
  const directory = `${repositoryRoot}/.github/workflows`;
  return readdirSync(directory)
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => ({
      file,
      parsed: requireRecord(
        parse(readFileSync(`${directory}/${file}`, "utf8")),
      ),
    }));
};

/** Every workflow file a pull request starts, parsed. */
const pullRequestWorkflows = () =>
  workflowFiles().filter(({ parsed }) =>
    Object.keys(requireRecord(parsed.on)).some((event) =>
      event.startsWith("pull_request"),
    ),
  );

void test("every workflow a pull request starts cancels that pull request's older run", () => {
  const started = pullRequestWorkflows();
  assert.deepEqual(
    started.map(({ file }) => file),
    ["ci.yml", "genericity-fork.yml", "genericity.yml", "ios-maestro.yml"],
  );
  started.forEach(({ file, parsed }) => {
    const concurrency = requireRecord(parsed.concurrency);
    // The fork workflow starts on a pull request event alone.
    assert.equal(
      concurrency["cancel-in-progress"],
      file === "genericity-fork.yml" || cancelOlderPullRequestRun,
      file,
    );
    const group = String(concurrency.group);
    assert.ok(group.includes("${{ github.workflow }}"), file);
    assert.ok(group.includes("github.event.pull_request.number ||"), file);
  });
});

/**
 * Whether GitHub's `paths` filter selects a changed file: patterns apply in
 * order, a `!` pattern excludes, and the last pattern that matches wins.
 * @param {string[]} patterns @param {string} changed
 */
const pathFilterSelects = (patterns, changed) =>
  patterns.reduce((selected, pattern) => {
    const excludes = pattern.startsWith("!");
    return matchesGlob(changed, excludes ? pattern.slice(1) : pattern)
      ? !excludes
      : selected;
  }, false);

// A web e2e spec cannot run in the iOS shell, and the iOS job takes 60 to 90
// minutes, so a change to e2e files alone must not start it. Any other web
// file, the shell, the SDK shell entry or the workflow itself still must.
// Not a required check on main, so a skipped run cannot block the merge queue.
void test("the iOS Maestro workflow starts for every change but one to web e2e files alone", () => {
  const iosWorkflow = workflowFiles().find(
    ({ file }) => file === "ios-maestro.yml",
  );
  assert.ok(iosWorkflow);
  const { paths } = requireRecord(
    requireRecord(iosWorkflow.parsed.on).pull_request,
  );
  assert.ok(Array.isArray(paths));
  const patterns = paths.map(String);
  const startsFor = (/** @type {string[]} */ changed) =>
    changed.some((file) => pathFilterSelects(patterns, file));

  assert.equal(startsFor(["apps/web/e2e/shell/x.spec.ts"]), false);
  assert.equal(startsFor(["apps/web/e2e/new-session/y.spec.ts"]), false);
  assert.equal(startsFor(["apps/web/src/app/page.tsx"]), true);
  assert.equal(startsFor(["apps/web/package.json"]), true);
  assert.equal(
    startsFor(["apps/web/e2e/shell/x.spec.ts", "apps/web/src/app/page.tsx"]),
    true,
  );
  assert.equal(startsFor(["apps/client/App.tsx"]), true);
  assert.equal(startsFor(["packages/sdk/src/shell/index.ts"]), true);
  assert.equal(startsFor([".github/workflows/ios-maestro.yml"]), true);
  assert.equal(startsFor(["docs/index.mdx"]), false);
});

/** The events a workflow's pull request trigger names, or its defaults. */
const pullRequestTypes = (/** @type {Record<string, unknown>} */ parsed) =>
  Object.entries(requireRecord(parsed.on))
    .filter(([event]) => event.startsWith("pull_request"))
    .flatMap(([, trigger]) => {
      const types = trigger === null ? undefined : requireRecord(trigger).types;
      return Array.isArray(types)
        ? types.map(String)
        : ["opened", "synchronize", "reopened"];
    });

// CICD-3: an edit of the title or description runs again on the same commit.
// Sharing the pull request's group, it cancelled the run already on that
// commit, and the merge queue counts that cancelled copy of a required check
// as failing. An edit's run takes a group of its own, its run ID.
void test("a run started by an edit of a pull request shares no group with another run, so it never cancels a run on the same commit", () => {
  const edited = pullRequestWorkflows().filter(({ parsed }) =>
    pullRequestTypes(parsed).includes("edited"),
  );
  assert.deepEqual(
    edited.map(({ file }) => file),
    ["genericity-fork.yml", "genericity.yml"],
  );
  edited.forEach(({ file, parsed }) => {
    const group = String(requireRecord(parsed.concurrency).group);
    assert.match(
      group,
      /\$\{\{ github\.event\.action == 'edited' && github\.run_id \|\| github\.event\.pull_request\.number \|\| github\.sha \}\}$/u,
      `${file}: an edited run must take github.run_id before the pull request number`,
    );
  });
  // ci.yml starts on the default events, which do not include an edit.
  assert.ok(!pullRequestTypes(workflow).includes("edited"));
});

void test("a push to main checks every commit since the last passing run for secrets and size", () => {
  const steps = workflowSteps(workflowJob("static"));
  const index = steps.findIndex(({ run }) =>
    String(run).includes("change-guard.mjs"),
  );
  const step = steps[index];
  assert.ok(
    index < steps.findIndex(({ name }) => name === "Run the static checks"),
  );
  assert.deepEqual(requireRecord(step?.env), { [baseVariable]: pushGuardBase });
  // A base outside the fetched history must not fail: main could then never
  // pass again. The growth job still reads the pushed commit.
  assert.equal(
    step?.run,
    [
      `if git cat-file -e "$${baseVariable}^{commit}" 2>/dev/null; then`,
      `  node scripts/quality/change-guard.mjs content --base "$${baseVariable}"`,
      "else",
      `  echo "::notice::The base commit $${baseVariable} is not in the fetched history; the growth job read the pushed commit."`,
      "fi",
      "",
    ].join("\n"),
  );
});

void test("a successful scope job with no base skips the push guard, and an unknown scope never does", () => {
  const step = workflowStep(
    workflowJob("static"),
    "Check every commit since the last passing run for secrets and size",
  );
  assert.equal(
    step.if,
    "${{ github.event_name == 'push' && (needs.scope.result != 'success' || needs.scope.outputs.base != '') }}",
  );
  const runs = (/** @type {string} */ result) =>
    evaluateCondition(
      step.if,
      {
        ["github.event_name"]: "push",
        ["needs.scope.outputs.base"]: "",
        ["needs.scope.result"]: result,
      },
      false,
    );
  // The growth job reads the pushed commit.
  assert.equal(runs("success"), false);
  unknownScopeResults.forEach((result) => {
    assert.equal(runs(result), true, result);
  });
});

void test("only the scope and metrics jobs may read workflow runs and artifacts, and only the scope, growth and metrics jobs may read pull requests", () => {
  const granted = new Map([
    // Both read the description of the pull request under test.
    ["growth", { contents: "read", ["pull-requests"]: "read" }],
    [
      "metrics",
      { actions: "read", contents: "read", ["pull-requests"]: "read" },
    ],
    // It also reads the pull request a pushed commit came from.
    ["scope", { actions: "read", contents: "read", ["pull-requests"]: "read" }],
  ]);
  workflowJobs.forEach((name) => {
    assert.deepEqual(workflowJob(name).permissions, granted.get(name), name);
  });
});

void test("the CI result job follows the other jobs, and the watchers follow it, one per watched gate", () => {
  assert.equal(jobNames[workflowJobs.length], "result");
  assert.deepEqual(jobNames.slice(workflowJobs.length + 1), watcherJobs);
});

void test("a watcher alone may write to Actions, to cancel its run", () => {
  assert.equal(
    JSON.stringify(workflow.permissions).includes("write"),
    false,
    "no workflow-level write",
  );
  [...workflowJobs, "result"].forEach((name) => {
    assert.doesNotMatch(
      JSON.stringify(workflowJob(name).permissions ?? {}),
      /write/u,
      name,
    );
  });
  watcherJobs.forEach((name) => {
    assert.deepEqual(workflowJob(name).permissions, { actions: "write" }, name);
  });
});

void test("a pull request run cancels at its first failed gate and a push never does", () => {
  assert.deepEqual(watcherJobs, [
    "cancel-after-static",
    "cancel-after-lint",
    "cancel-after-quality",
    "cancel-after-test",
    "cancel-after-test-node",
    "cancel-after-test-web",
    "cancel-after-web-e2e",
    "cancel-after-native-host-linux",
    "cancel-after-native-host-macos",
    "cancel-after-desktop-native",
    "cancel-after-cli-diff",
    "cancel-after-release-tarballs",
  ]);
  watchedGates.forEach((gate, index) => {
    const name = watcherJobs[index] ?? "";
    const job = workflowJob(name);
    // It waits for its own gate alone, so it starts when that gate ends.
    assert.equal(job.needs, gate, name);
    // It runs on a failed gate of a pull request of this repository, never
    // on another event: a fork's token cannot cancel the run. failure() is
    // true when any earlier job failed, the scope job too, so it also reads
    // its own gate's result.
    assert.equal(
      job.if,
      `\${{ failure() && needs.${gate}.result == 'failure' && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}`,
      name,
    );
    assert.equal(job["runs-on"], hosted, name);
  });
});

/** A label of a runner GitHub hosts: the latest images, and the pinned arm64 Linux and macOS ones. */
const hostedRunner =
  /^(?:(?:macos|ubuntu|windows)-latest|ubuntu-24\.04-arm|macos-15)$/u;
/** The one expression a job's runner may be: a literal of its own matrix. */
const matrixRunner = "${{ matrix.runner }}";

/**
 * The runner labels a job may land on: its own label, or each `runner` its
 * matrix lists when it names `matrix.runner`.
 * @param {Record<string, unknown>} job
 */
const runnerLabels = (job) => {
  if (job["runs-on"] !== matrixRunner) return [String(job["runs-on"])];
  const matrix = requireRecord(requireRecord(job.strategy).matrix);
  assert.deepEqual(Object.keys(matrix), ["include"], "a literal list alone");
  assert.ok(Array.isArray(matrix.include));
  return matrix.include.map((entry) => String(requireRecord(entry).runner));
};

// The repository is public: every job of every workflow runs on a plain
// GitHub-hosted label, never an expression that could pick another runner;
// a matrix runner is a literal label of that matrix.
void test("every job of every workflow runs on a GitHub-hosted runner", () => {
  workflowFiles().forEach(({ file, parsed }) => {
    Object.entries(requireRecord(parsed.jobs)).forEach(([name, job]) => {
      const labels = runnerLabels(requireRecord(job));
      assert.ok(labels.length > 0, `${file}: ${name}`);
      labels.forEach((label) => {
        assert.match(label, hostedRunner, `${file}: ${name}`);
      });
    });
  });
  assert.equal(workflowJob("native-host-macos")["runs-on"], "macos-latest");
});

/**
 * Inline, so it runs no code from the checkout: publish checks out the
 * release commit, and a local action from that tree would let it run. One
 * line, as ci.yml repeats it in every job under its size limit.
 */
const nodeWriteAccessStep = {
  name: "Remove group and other write access from Node.js",
  run: 'n="$(realpath "$(type -P node)")" && [[ $n == "${RUNNER_TOOL_CACHE:?}"/?*/bin/node ]] && chmod -R go-w "${n%/bin/node}"',
  "timeout-minutes": 1,
};

/**
 * Each job whose step after `actions/setup-node` is not the one that removes
 * group and other write access from Node.js, as `file: job`.
 * @param {ReadonlyArray<{ file: string; parsed: Record<string, unknown> }>} files
 */
const unprotectedNodeSetups = (files) =>
  files.flatMap(({ file, parsed }) =>
    Object.entries(requireRecord(parsed.jobs)).flatMap(([name, job]) => {
      const { steps } = requireRecord(job);
      if (!Array.isArray(steps)) return [];
      return steps
        .map(requireRecord)
        .flatMap((step, index, all) =>
          String(step.uses ?? "").startsWith("actions/setup-node@") &&
          !isDeepStrictEqual(all[index + 1], nodeWriteAccessStep)
            ? [`${file}: ${name}`]
            : [],
        );
    }),
  );

/**
 * The jobs that set up Node.js without the write-access step, each with its
 * reason: none runs Maia's Node runtime check, which refuses a runtime that
 * group or others may write.
 */
const nodeWriteAccessLeftOut = Object.freeze({
  "genericity-fork.yml: genericity":
    "the fork scan runs the genericity script alone, and keeps its steps to the few it names",
  "native-canary.yml: native-canary":
    "the native canary builds and checks the native programs, and reports without failing the job",
  "publish.yml: latest":
    "the OIDC job runs npm and the publish script alone, and installs nothing else",
  "publish.yml: publish":
    "the OIDC job runs npm and the publish script alone, and installs nothing else",
});

// The ubuntu-26.04 image ships Node.js 24.24.0 in its tool cache with files
// that group or others may write, setup-node uses that copy unchanged, and
// the Node service refuses such a runtime. A new job that sets up Node.js
// either runs the step or joins the list above with its reason.
void test("every step that sets up Node.js is followed by the one that removes group and other write access, or its job is left out with a reason", () => {
  const files = workflowFiles();
  assert.ok(
    files.some(({ parsed }) =>
      JSON.stringify(parsed).includes('"actions/setup-node@'),
    ),
  );
  assert.deepEqual(
    unprotectedNodeSetups(files).toSorted(),
    Object.keys(nodeWriteAccessLeftOut).toSorted(),
  );
  Object.entries(nodeWriteAccessLeftOut).forEach(([job, reason]) => {
    assert.match(reason, /\S/u, job);
  });
});

/** A file's permission bits. @param {string} path */
const permissions = (path) => statSync(path).mode & 0o777;

/** An empty file with these permissions. @param {string} path @param {number} mode */
const writeWithMode = (path, mode) => {
  writeFileSync(path, "");
  chmodSync(path, mode);
};

/**
 * A runner in miniature for the write-access step under `root`: the commands
 * a step may use and no Node.js, a tool cache holding a Node.js anyone may
 * write, another outside it, and the job's working directory, which a failed
 * lookup once changed.
 * @param {string} root
 */
const writeAccessRunner = (root) => {
  const tools = `${root}/tools`;
  const install = `${root}/cache/node/24.24.0/x64`;
  [tools, `${install}/bin`, `${root}/work`, `${root}/outside`].forEach(
    (folder) => mkdirSync(folder, { recursive: true }),
  );
  const [bash = "", ...commands] = ["bash", "chmod", "dirname", "realpath"].map(
    (name) =>
      spawnSync("bash", ["-c", `type -P ${name}`], {
        encoding: "utf8",
      }).stdout.trim(),
  );
  commands.forEach((found) => {
    symlinkSync(found, `${tools}/${found.split("/").at(-1) ?? ""}`);
  });
  writeWithMode(`${install}/bin/node`, 0o777);
  chmodSync(`${install}/bin`, 0o777);
  writeWithMode(`${root}/work/file`, 0o666);
  writeWithMode(`${root}/outside/node`, 0o777);
  const run = (/** @type {Record<string, string>} */ extra) =>
    spawnSync(bash, ["-e", "-c", nodeWriteAccessStep.run], {
      cwd: `${root}/work`,
      encoding: "utf8",
      env: { ["PATH"]: tools, ...extra },
    });
  return { cache: `${root}/cache`, install, run, tools };
};

void test("the write-access step fails, and changes nothing, when it finds no Node.js in the tool cache", (context) => {
  // Its real path: realpath resolves a temporary folder that is a link.
  const root = realpathSync(mkdtempSync(`${tmpdir()}/node-write-access-`));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const { cache, install, run, tools } = writeAccessRunner(root);
  const cacheNamed = { ["RUNNER_TOOL_CACHE"]: cache };
  assert.notEqual(run(cacheNamed).status, 0, "no Node.js on PATH");
  const elsewhere = run({
    ...cacheNamed,
    ["PATH"]: `${root}/outside:${tools}`,
  });
  assert.notEqual(elsewhere.status, 0, "a Node.js outside the tool cache");
  const noCache = run({ ["PATH"]: `${install}/bin:${tools}` });
  assert.notEqual(noCache.status, 0, "no tool cache named");
  assert.equal(permissions(`${root}/outside/node`), 0o777);
  assert.equal(permissions(`${install}/bin/node`), 0o777);
  assert.equal(permissions(`${root}/work/file`), 0o666);
});

void test("the write-access step removes group and other write access from the Node.js in the tool cache", (context) => {
  // Its real path: realpath resolves a temporary folder that is a link.
  const root = realpathSync(mkdtempSync(`${tmpdir()}/node-write-access-`));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const { cache, install, run, tools } = writeAccessRunner(root);
  mkdirSync(`${root}/linked`);
  symlinkSync(`${install}/bin/node`, `${root}/linked/node`);
  const cached = run({
    ["PATH"]: `${root}/linked:${tools}`,
    ["RUNNER_TOOL_CACHE"]: cache,
  });
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal(permissions(`${install}/bin/node`), 0o755);
  assert.equal(permissions(`${install}/bin`), 0o755);
});

void test("a job that sets up Node.js without removing write access is reported", () => {
  const setup = {
    uses: "actions/setup-node@0",
    with: { "node-version-file": ".node-version" },
  };
  const planted = {
    file: "planted.yml",
    parsed: {
      jobs: {
        bare: { steps: [setup, { run: "node --version" }] },
        guarded: { steps: [setup, nodeWriteAccessStep] },
        last: { steps: [setup] },
        reusable: { uses: "./.github/workflows/other.yml" },
      },
    },
  };
  assert.deepEqual(unprotectedNodeSetups([planted]), [
    "planted.yml: bare",
    "planted.yml: last",
  ]);
});

void test("a watcher runs one command that a fork's read-only token cannot fail", () => {
  watcherJobs.forEach((name) => {
    const steps = workflowSteps(workflowJob(name));
    assert.equal(steps.length, 1, name);
    assert.deepEqual(steps[0]?.env, {
      ["GH_REPO"]: "${{ github.repository }}",
      ["GH_TOKEN"]: "${{ github.token }}",
    });
    // A fork's token cannot cancel; that must never fail the job.
    assert.match(
      String(steps[0]?.run),
      /^gh run cancel "\$GITHUB_RUN_ID" \|\| echo "::notice::/u,
      name,
    );
    assert.equal(steps[0]?.["continue-on-error"], undefined, name);
  });
});

void test("no gate cancels the run itself", () => {
  // The gates themselves cancel nothing and never read the token to do so.
  gateJobs.forEach((name) => {
    assert.doesNotMatch(jobCommands(name).join("\n"), /gh run cancel/u, name);
  });
});

void test("a pull request stops the other shards at the first failure, main does not", () => {
  const strategy = requireRecord(workflowJob("test-node").strategy);
  assert.equal(
    strategy["fail-fast"],
    "${{ github.event_name == 'pull_request' }}",
  );
  assert.equal(requireRecord(workflowJob("test").strategy)["fail-fast"], false);
});

void test("no job but scope, growth and the secret scan waits for another, and none waits for quality", () => {
  workflowJobs.forEach((name) => {
    const { needs } = workflowJob(name);
    assert.equal(
      needs,
      name === "scope" || unscopedJobs.has(name) ? undefined : "scope",
      name,
    );
  });
});

void test("every gate runs unless cancelled, so a failed scope job cannot skip it", () => {
  assert.deepEqual(gateJobs, [
    "static",
    "lint",
    "quality",
    "test",
    "test-node",
    "test-web",
    "web-e2e",
    "native-host-linux",
    "native-host-macos",
    "desktop-native",
    "cli-diff",
    "release-tarballs",
    "metrics",
  ]);
  gateJobs.forEach((name) => {
    const condition = String(workflowJob(name).if);
    assert.match(condition, /^\$\{\{ !cancelled\(\)( && .+)? \}\}$/u, name);
    assert.doesNotMatch(condition, /== 'true'/u, name);
  });
  qualityJobs.forEach((name) => {
    assert.equal(workflowJob(name).if, "${{ !cancelled() }}", name);
  });
  assert.equal(workflowJob("scope").if, undefined);
  assert.equal(workflowJob("growth").if, undefined);
});

void test("a failed scope job runs every gate, even when it left a false output behind", () => {
  gateJobs.forEach((name) => {
    const failed = (/** @type {string} */ value) =>
      gateRuns(name, { result: "failure", value });
    assert.equal(failed("false"), true, `${name}: retained false`);
    assert.equal(failed(""), true, `${name}: no output`);
    assert.equal(gateRuns(name, { result: "success", value: "true" }), true);
    assert.equal(
      gateRuns(name, { result: "success", value: "false" }),
      qualityJobs.has(name),
      `${name}: a successful scope can still skip`,
    );
    assert.equal(
      gateRuns(name, { cancelled: true, result: "cancelled", value: "true" }),
      false,
      name,
    );
  });
});

/** Every job that waits for the scope job, read from the workflow. */
const scopeDependents = () =>
  jobNames.filter((name) => {
    const { needs } = workflowJob(name);
    return name !== "result" && [needs].flat().includes("scope");
  });

const unknownScopeAction = "./.github/actions/unknown-scope";
/** The one step of the local unknown-scope action. */
const unknownScopeActionStep = () => {
  const manifest = requireRecord(
    parse(
      readFileSync(
        `${repositoryRoot}/.github/actions/unknown-scope/action.yml`,
        "utf8",
      ),
    ),
  );
  const runs = requireRecord(manifest.runs);
  assert.equal(runs.using, "composite");
  assert.ok(Array.isArray(runs.steps));
  assert.equal(runs.steps.length, 1);
  return requireRecord(runs.steps[0]);
};

/**
 * Runs the unknown-scope action's step on a scope result, in the shell
 * Actions gives a run step, and returns its output and step summary.
 * @param {string} result
 */
const runUnknownScopeStep = (result) => {
  const step = unknownScopeActionStep();
  const directory = mkdtempSync(`${tmpdir()}/unknown-scope-`);
  const summary = `${directory}/summary.md`;
  writeFileSync(summary, "");
  try {
    const run = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", String(step.run)],
      {
        encoding: "utf8",
        env: {
          ["GITHUB_STEP_SUMMARY"]: summary,
          ["PATH"]: env.PATH ?? "",
          ["SCOPE_RESULT"]: result,
        },
      },
    );
    return { ...run, summary: readFileSync(summary, "utf8") };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("every job that needs the scope runs the one unknown-scope action after its checkout, and none exits on an unknown scope", () => {
  assert.deepEqual(scopeDependents(), gateJobs);
  scopeDependents().forEach((name) => {
    const steps = workflowSteps(workflowJob(name));
    assert.equal(steps[0]?.name, "Check out source", name);
    assert.deepEqual(
      steps[1],
      {
        name: "Say whether the scope is known",
        uses: unknownScopeAction,
        with: { result: "${{ needs.scope.result }}" },
      },
      `${name}: it always runs, right after the checkout`,
    );
    steps.forEach((step) => {
      assert.doesNotMatch(
        String(step.run ?? ""),
        /SCOPE_RESULT[\s\S]*exit 1/u,
        `${name}: ${String(step.name)} exits on an unknown scope`,
      );
    });
  });
});

void test("the unknown-scope action warns and writes the summary on an unknown scope, and is silent on a known one", () => {
  const step = unknownScopeActionStep();
  assert.equal(step.shell, "bash");
  assert.equal(step["continue-on-error"], undefined);
  assert.deepEqual(step.env, { ["SCOPE_RESULT"]: "${{ inputs.result }}" });
  unknownScopeResults.forEach((result) => {
    const run = runUnknownScopeStep(result);
    assert.equal(run.status, 0, `${result}: ${run.stderr}`);
    assert.match(run.stdout, /^::warning title=Scope unknown::.*every check/mu);
    assert.match(run.summary, /^\*\*Scope unknown:\*\* .*every check/mu);
  });
  const known = runUnknownScopeStep("success");
  assert.equal(known.status, 0, known.stderr);
  assert.equal(known.stdout, "");
  assert.equal(known.summary, "");
});

/** Every output of the scope job but the base. */
const scopeOutputs = [
  "cli",
  "client",
  "journey",
  "native",
  "node",
  "packages",
  "tested",
  "web",
];

void test("an unknown scope treats every scope output as true: every job that reads one starts", () => {
  const outputs = scopeOutputs;
  scopeDependents().forEach((name) => {
    unknownScopeResults.forEach((result) => {
      // Whatever the scope job left behind, even every output saying skip.
      ["", "false", "true"].forEach((left) => {
        const context = {
          ...Object.fromEntries(
            outputs.map((output) => [
              `needs.scope.outputs.${output}`,
              output === "tested" ? (left === "false" ? "true" : left) : left,
            ]),
          ),
          ["github.event_name"]: "push",
          ["needs.scope.result"]: result,
        };
        assert.equal(
          evaluateCondition(workflowJob(name).if, context, false),
          true,
          `${name}: scope ${result}, outputs ${left}`,
        );
      });
    });
  });
});

void test("no step decides from a scope output: only job conditions read them", () => {
  jobNames.forEach((name) => {
    workflowSteps(workflowJob(name)).forEach((step) => {
      assert.doesNotMatch(
        String(step.if ?? ""),
        /needs\.scope\.outputs\.(?!base\b)/u,
        `${name}: ${String(step.name)}`,
      );
    });
  });
});

/**
 * Evaluates `${{ a || b }}`: the first operand that is not empty.
 * @param {string} expression @param {Readonly<Record<string, string>>} context
 */
const evaluateEither = (expression, context) =>
  expression
    .replace(/^\$\{\{ (.*) \}\}$/u, "$1")
    .split(" || ")
    .map((key) => context[key] ?? "")
    .find((value) => value !== "") ?? "";

const mergeGroupBase = "a".repeat(40);
const before = "b".repeat(40);
/** The base inputs of an event, with the scope job's base. @param {string} event @param {string} base */
const baseContext = (event, base) => ({
  ["github.event.before"]: event === "push" ? before : "",
  ["github.event.merge_group.base_sha"]:
    event === "merge_group" ? mergeGroupBase : "",
  ["github.event_name"]: event,
  ["needs.scope.outputs.base"]: base,
});

void test("an unknown scope picks a base per event that never narrows what runs", () => {
  const context = baseContext;
  // A known base always wins.
  ["push", "merge_group"].forEach((event) => {
    assert.equal(
      evaluateEither(pushBase, context(event, "c".repeat(40))),
      "c".repeat(40),
    );
  });
  // A merge group: its base commit from the event. When the scope job did
  // not succeed, MAIA_SCOPE_UNKNOWN takes precedence over this base and the
  // job runs every package.
  assert.equal(
    evaluateEither(pushBase, context("merge_group", "")),
    mergeGroupBase,
  );
  // A push: none, so change-scope runs every package; the commit before the
  // push could miss the changes of an earlier failed run.
  assert.equal(evaluateEither(pushBase, context("push", "")), "");
  const push = changedPathsFor({
    environment: { [baseVariable]: "", ["GITHUB_EVENT_NAME"]: "push" },
    root: repositoryRoot,
  });
  assert.ok("error" in push, "no base on a push runs everything");
  // A pull request diffs its merge commit and reads no base.
  assert.equal(evaluateEither(pushBase, context("pull_request", "")), "");
  // The static job's push guard reads from the commit before the push
  // rather than skip.
  assert.equal(evaluateEither(pushGuardBase, context("push", "")), before);
});

void test("every job that needs the scope reads one of the two fallback bases", () => {
  scopeDependents().forEach((name) => {
    const job = workflowJob(name);
    const bases = [job.env, ...workflowSteps(job).map((step) => step.env)]
      .flatMap((variables) =>
        variables === undefined ? [] : [requireRecord(variables)[baseVariable]],
      )
      .filter((value) => value !== undefined);
    bases.forEach((value) => {
      assert.ok(
        [pushBase, pushGuardBase].includes(String(value)),
        `${name}: ${String(value)}`,
      );
    });
  });
});

void test("a failed scope job alone never cancels the run: each watcher reads its own gate", () => {
  watchedGates.forEach((gate) => {
    const watcher = workflowJob(`cancel-after-${gate}`);
    const watch = (/** @type {string} */ result) =>
      evaluateCondition(
        watcher.if,
        {
          ...pullRequestFrom(false),
          [`needs.${gate}.result`]: result,
          ["failure()"]: "true",
        },
        false,
      );
    assert.equal(watch("success"), false, `${gate}: only the scope job failed`);
    assert.equal(watch("failure"), true, gate);
  });
});

void test("no job or step may fail without failing its check", () => {
  [...workflowJobs, "result"].forEach((name) => {
    const job = workflowJob(name);
    assert.equal(job["continue-on-error"], undefined, name);
    workflowSteps(job).forEach((step) => {
      assert.equal(
        step["continue-on-error"],
        undefined,
        `${name}: ${String(step.name)}`,
      );
    });
  });
});

const installPnpmAction = "./.github/actions/install-pnpm";

void test("every job that installs pnpm does it through the one local action, after the checkout", () => {
  const installing = workflowJobs.filter((name) =>
    workflowSteps(workflowJob(name)).some((step) =>
      String(step.uses ?? "").includes("pnpm"),
    ),
  );
  assert.deepEqual(
    installing,
    workflowJobs.filter((name) => !unscopedJobs.has(name)),
  );
  installing.forEach((name) => {
    const steps = workflowSteps(workflowJob(name));
    const install = steps.findIndex(({ uses }) => uses === installPnpmAction);
    const checkout = steps.findIndex(({ uses }) =>
      String(uses).startsWith("actions/checkout@"),
    );
    assert.ok(checkout !== -1 && checkout < install, name);
    assert.equal(steps[install]?.name, "Install pnpm", name);
    assert.equal(steps[install]?.with, undefined, name);
    assert.equal(
      steps.filter(({ uses }) => String(uses ?? "").includes("pnpm")).length,
      1,
      name,
    );
  });
});

/** The steps of the local action that installs pnpm. */
const installPnpmSteps = () => {
  const manifest = `${repositoryRoot}/.github/actions/install-pnpm/action.yml`;
  const action = requireRecord(parse(readFileSync(manifest, "utf8")));
  const runs = requireRecord(action.runs);
  assert.equal(runs.using, "composite");
  assert.ok(Array.isArray(runs.steps));
  return runs.steps.map(requireRecord);
};

void test("the local action installs the pinned pnpm and tries once more, after a pause, only when the first attempt failed", () => {
  const [first, pause, second, ...more] = installPnpmSteps();
  assert.deepEqual(more, []);
  assert.match(
    String(first?.uses),
    /^pnpm\/action-setup@[0-9a-f]{40}$/u,
    "a commit, not a tag",
  );
  assert.deepEqual(first?.with, {
    ["run_install"]: false,
    version: rootManifest.packageManager.replace(/^pnpm@/u, ""),
  });
  // The first attempt alone may fail without failing the job: the second
  // attempt stands for it, and fails the step when it fails too.
  assert.equal(first?.["continue-on-error"], true);
  const afterFailure = `\${{ steps.${String(first?.id)}.outcome == 'failure' }}`;
  assert.equal(pause?.if, afterFailure);
  assert.match(String(pause?.run), /^sleep \d+$/u);
  assert.equal(second?.if, afterFailure);
  assert.equal(second?.uses, first?.uses);
  assert.deepEqual(second?.with, first?.with);
  assert.equal(second?.["continue-on-error"], undefined);
});

void test("the quality job records and uploads the tested tree before it saves the cache", () => {
  const steps = workflowSteps(workflowJob("quality"));
  assert.deepEqual(
    steps.slice(-4).map(({ name }) => name),
    [
      "Typecheck and build",
      "Record the tested tree",
      "Upload the tested tree",
      "Save Turborepo cache",
    ],
  );
  const [record, upload] = steps.slice(-3, -1);
  assert.equal(record?.id, "tree");
  assert.equal(
    requireRecord(upload?.with).name,
    "tested-tree-${{ steps.tree.outputs.tree }}",
  );
  assert.equal(
    requireRecord(upload?.with).path,
    "${{ runner.temp }}/tested-tree",
  );
  [record, upload].forEach((step) => {
    assert.equal(step?.if, undefined);
    assert.equal(step?.["continue-on-error"], undefined);
  });
  assert.ok(
    !workflowSteps(workflowJob("scope")).some(({ id }) => id === "tree"),
  );
});

void test("the recorded tree is the tested commit's own, written where the upload reads it", () => {
  const record = workflowStep(workflowJob("quality"), "Record the tested tree");
  assert.equal(
    String(record.run).trim(),
    [
      `git rev-parse 'HEAD^{tree}' > "$RUNNER_TEMP/tested-tree"`,
      `echo "tree=$(cat "$RUNNER_TEMP/tested-tree")" >> "$GITHUB_OUTPUT"`,
    ].join("\n"),
  );
});

void test("the lint, quality, metrics and Node test jobs restore the newest Turbo cache; the other test jobs restore none", () => {
  ["lint", "quality", "test-node", "metrics"].forEach((name) => {
    const cache = cacheConfiguration(
      workflowJob(name),
      "Restore Turborepo cache",
      restoreCacheAction,
    );
    assert.equal(cache.key, exactCacheKey);
    assert.equal(cache.path, ".cache/turbo");
    assert.equal(
      cache["restore-keys"],
      "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-\n" +
        "turbo-${{ runner.os }}-\n",
    );
  });
  // A restore takes 3 to 4 s; each Node shard built its packages cold in 26
  // to 46 s (run 50189228668). The other test jobs restore none until a
  // measurement shows a restore pays for them.
  assert.deepEqual(
    turboCacheSteps().map(({ name }) => name),
    ["lint", "quality", "quality", "test-node", "metrics"],
  );

  testJobs.forEach((name) => {
    assert.equal(
      workflowStep(workflowJob(name), "Run package tests").run,
      "${{ matrix.command }}",
    );
  });
});

void test("only a push to main saves the Turbo cache, last, from the quality job", () => {
  const saves = turboCacheSteps().filter(
    ({ step }) => !String(step.uses).startsWith("actions/cache/restore@"),
  );
  assert.deepEqual(
    saves.map(({ name }) => name),
    ["quality"],
  );
  const steps = workflowSteps(workflowJob("quality"));
  const save = steps.at(-1);
  assert.equal(save?.name, "Save Turborepo cache");
  assert.equal(save?.uses, saveCacheAction);
  assert.equal(save?.if, "${{ github.event_name == 'push' }}");
  assert.equal(save?.["continue-on-error"], undefined);
  assert.deepEqual(save?.with, {
    key: exactCacheKey,
    path: ".cache/turbo",
  });
  // The cache holds no test result, so a job that restores it runs every
  // test: the one job that saves it never runs a test task.
  steps
    .flatMap(({ run }) => [...String(run).matchAll(/turbo run ([^\n]*)/gu)])
    .flatMap(([, tasks]) => String(tasks).split(/\s+/u))
    .forEach((task) => {
      assert.ok(!/(?:^|#)test(?::|$)/u.test(task), task);
    });
});

const sessionBrowser = {
  key: "chromium-headless-shell-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/browsers.json') }}",
  path: "~/.cache/ms-playwright",
};
const installSessionBrowser =
  "pnpm --filter @maiaos/node exec playwright-core install chromium-headless-shell";

/** The named steps of a job, in its order. @param {string} job @param {ReadonlyArray<string>} names */
const stepOrder = (job, names) =>
  workflowSteps(workflowJob(job))
    .map(({ name }) => String(name))
    .filter((name) => names.includes(name));

void test("the Node test shards restore the Session browser before they install it", () => {
  const job = workflowJob("test-node");
  assert.deepEqual(
    cacheConfiguration(job, "Restore the Session browser", restoreCacheAction),
    sessionBrowser,
  );
  // The install finds a restored browser in place and fetches a missing one.
  assert.equal(
    workflowStep(job, "Install the Session browser").run,
    installSessionBrowser,
  );
  // The key hashes a file the dependency install writes.
  const order = [
    "Install dependencies",
    "Restore the Session browser",
    "Install the Session browser",
    "Run package tests",
  ];
  assert.deepEqual(stepOrder("test-node", order), order);
});

void test("the Node shards build their packages without the shard argument, then run the test task alone", () => {
  // Turbo hashes a run's pass-through arguments into every task of the run,
  // so a build inside the sharded command never matched the cache the
  // quality job saves (run 50198148957). The shard command runs the test
  // task without its build, so the same job builds the same packages first.
  const job = workflowJob("test-node");
  const build = String(workflowStep(job, "Build the Node's packages").run);
  assert.equal(build, "pnpm exec turbo run build --filter=@maiaos/node");
  assert.equal(
    workflowStep(job, "Run package tests").run,
    "${{ matrix.command }}",
  );
  const order = [
    "Restore Turborepo cache",
    "Install dependencies",
    "Build the Node's packages",
    "Run package tests",
  ];
  assert.deepEqual(stepOrder("test-node", order), order);
  matrixEntries("test-node").forEach(({ command }) => {
    assert.match(
      String(command),
      /^pnpm exec turbo run test --only --filter=@maiaos\/node -- --shard=\d+\/\d+$/u,
    );
  });
});

/**
 * Runs a step's shell command with `pnpm` and `node` replaced by stand-ins
 * that record their arguments and exit 0, and returns the calls.
 * @param {ReadonlyArray<string>} commands
 */
const dispatchedCalls = (commands) => {
  const bin = mkdtempSync(`${tmpdir()}/maia-node-shard-`);
  try {
    ["node", "pnpm"].forEach((name) => {
      writeFileSync(
        `${bin}/${name}`,
        `#!/bin/sh\nprintf '${name} %s\\n' "$*" >> "${bin}/calls"\n`,
      );
      chmodSync(`${bin}/${name}`, 0o755);
    });
    return commands.map((command) => {
      writeFileSync(`${bin}/calls`, "");
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", command], {
        cwd: repositoryRoot,
        env: { ...env, ["PATH"]: `${bin}:${String(env.PATH)}` },
      });
      assert.equal(result.status, 0, command);
      return readFileSync(`${bin}/calls`, "utf8");
    });
  } finally {
    rmSync(bin, { force: true, recursive: true });
  }
};

void test("a scheduled Node shard builds and runs its Vitest shard, whatever a second reading of the diff would select", () => {
  // A failed scope job starts every shard (unknown-scope). A shard that read
  // the diff again could select nothing and exit 0 before Turbo started, so
  // the required result counted a shard that ran no test. The stand-in node
  // exits 0, as change-scope does when it selects nothing; the commands must
  // still reach Turbo's build and the shard's test task.
  const build = String(
    workflowStep(workflowJob("test-node"), "Build the Node's packages").run,
  );
  const shards = matrixEntries("test-node");
  const calls = dispatchedCalls([
    build,
    ...shards.map(({ command }) => String(command)),
  ]);
  assert.equal(calls[0], "pnpm exec turbo run build --filter=@maiaos/node\n");
  shards.forEach((_, index) => {
    assert.equal(
      calls[index + 1],
      `pnpm exec turbo run test --only --filter=@maiaos/node -- --shard=${String(index + 1)}/${String(shards.length)}\n`,
    );
  });
});

/**
 * A command as the shell runs it: the root script's body when the command
 * is `pnpm <script>` or `pnpm run <script>`, else the command itself.
 * @param {string} command
 */
const expandedCommand = (command) => {
  const script = /^pnpm (?:run )?([\w:-]+)$/u.exec(command.trim())?.[1];
  return script === undefined
    ? command
    : (rootManifest.scripts[script] ?? command);
};

/**
 * Every command of a job but the scope job that reads the change again,
 * found by scanning every step of ci.yml, the matrix commands a step runs
 * and the root scripts a step calls, each with the environment it runs in
 * (the workflow's, the job's and the step's).
 */
const rescopedCommands = () =>
  jobNames
    .filter((name) => name !== "scope")
    .flatMap((name) => {
      const job = workflowJob(name);
      return workflowSteps(job).flatMap((step) => {
        const run = String(step.run ?? "");
        const variables = {
          ...requireRecord(workflow.env ?? {}),
          ...requireRecord(job.env ?? {}),
          ...requireRecord(step.env ?? {}),
        };
        return (
          run.includes("matrix.command")
            ? matrixEntries(name).map(({ command }) => String(command))
            : [run]
        ).map((command) => ({
          command: expandedCommand(command),
          name,
          variables,
        }));
      });
    })
    .filter(({ command }) => command.includes("change-scope.mjs"));

/**
 * A job's environment when the scope job left `result`, with a base whose
 * diff selects no package: the commit checked out.
 * @param {Readonly<Record<string, unknown>>} variables @param {string} result
 */
const failedScopeEnvironment = (variables, result) => {
  const head = runGit(repositoryRoot, ["rev-parse", "HEAD"]).stdout.trim();
  return {
    ...Object.fromEntries(
      Object.entries(variables).map(([key, value]) => [
        key,
        value === pushBase
          ? head
          : String(
              evaluateCondition(
                value,
                { ["needs.scope.result"]: result },
                false,
              ),
            ),
      ]),
    ),
    ["GITHUB_EVENT_NAME"]: "merge_group",
  };
};

/**
 * What change-scope hands Turborepo for a job's command when the scope job
 * left `result`, over a diff that selects no package.
 * @param {Readonly<{ command: string; variables: Readonly<Record<string, unknown>> }>} job
 * @param {string} result
 */
const turboUnder = ({ command, variables }, result) => {
  const environment = failedScopeEnvironment(variables, result);
  const words = command.split(" ");
  const options = parseScopeArguments(
    words.slice(words.indexOf("scripts/quality/change-scope.mjs") + 1),
  );
  const scope = jobScope({
    changes: changedPathsFor({ environment, root: repositoryRoot }),
    environment,
    root: repositoryRoot,
  });
  return {
    options,
    turbo: scopedTurboArguments({ options, root: repositoryRoot, scope }),
  };
};

/**
 * The workspace's package names, listed by hand from pnpm-workspace.yaml's
 * entries (apps/*, packages/* and services/* but the two prototypes, and
 * extensions), so the expected sets do not come from change-scope's own
 * listing.
 */
const handListedPackages = () =>
  runGit(repositoryRoot, [
    "ls-files",
    "--",
    ":(glob)apps/*/package.json",
    "extensions/package.json",
    ":(glob)packages/*/package.json",
    ":(glob)services/*/package.json",
  ])
    .stdout.split("\n")
    .filter(
      (path) => path !== "" && !/^services\/[\w-]+-prototype\//u.test(path),
    )
    .map((path) =>
      String(
        requireRecord(
          /** @type {unknown} */ (
            JSON.parse(readFileSync(`${repositoryRoot}/${path}`, "utf8"))
          ),
        ).name,
      ),
    )
    .toSorted();

/**
 * A job's Turbo words and the packages it may run, read by hand from its
 * command: every package, the `--include` ones, or all but the `--exclude` ones.
 * @param {string} command @param {ReadonlyArray<string>} packages
 */
const expectedRun = (command, packages) => {
  const words = command.split(" ");
  const options = words.slice(
    words.indexOf("scripts/quality/change-scope.mjs") + 1,
    words.indexOf("turbo"),
  );
  const named = (/** @type {string} */ flag) =>
    options.filter((_, index) => options[index - 1] === flag);
  const include = named("--include");
  const exclude = named("--exclude");
  const filtered = include.length > 0 || exclude.length > 0;
  return {
    filters: filtered
      ? (include.length > 0 ? include : packages)
          .filter((name) => !exclude.includes(name))
          .toSorted()
      : [],
    tasks: words.slice(words.indexOf("turbo") + 1),
  };
};

void test("after a failed scope job, every job that reads the change again runs every package its options allow", () => {
  // Such a job read a diff that could select no package and pass with no
  // task run. MAIA_SCOPE_UNKNOWN makes change-scope select every package.
  const jobs = rescopedCommands();
  assert.deepEqual(
    jobs.map(({ name }) => name),
    ["lint", "lint", "quality", "test", "test-web"],
  );
  const packages = handListedPackages();
  ["@maiaos/cli", "@maiaos/node", "@maiaos/web"].forEach((name) => {
    assert.ok(packages.includes(name), name);
  });
  jobs.forEach((job) => {
    // With a scope, the same diff selects nothing: the job skips Turbo.
    assert.equal(turboUnder(job, "success").turbo, undefined, job.command);
    const expected = expectedRun(job.command, packages);
    [...unknownScopeResults, "skipped"].forEach((result) => {
      const turbo = [...(turboUnder(job, result).turbo ?? [])];
      const filters = turbo.filter((word) => word.startsWith("--filter="));
      assert.deepEqual(
        {
          filters: filters.map((word) => word.slice(9)).toSorted(),
          tasks: turbo.filter((word) => !filters.includes(word)),
        },
        expected,
        `${job.command}: scope ${result}`,
      );
    });
  });
});

void test("each such job reads the scope job's result: unknown unless it succeeded, and then its base", () => {
  const base = "c".repeat(40);
  rescopedCommands().forEach(({ command, variables }) => {
    const unknown = variables[unknownScopeVariable];
    assert.equal(unknown, unknownScope, `${command}: ${unknownScopeVariable}`);
    [...unknownScopeResults, "skipped", "success"].forEach((result) => {
      assert.equal(
        evaluateCondition(unknown, { ["needs.scope.result"]: result }, false),
        result !== "success",
        `${command}: scope ${result}`,
      );
    });
    // A merge group's job reuses the base the scope job chose.
    assert.equal(
      evaluateEither(
        String(variables[baseVariable]),
        baseContext("merge_group", base),
      ),
      base,
      command,
    );
  });
});

void test("after a scope job that succeeded, a job selects what the scope job's plan selects for the same base", () => {
  // The commit checked out always exists. Its parent may be missing from a
  // shallow checkout, which still compares the empty diff.
  const bases = ["HEAD", "HEAD~1"]
    .map((revision) => runGit(repositoryRoot, ["rev-parse", revision]))
    .filter(({ status }) => status === 0)
    .map(({ stdout }) => stdout.trim());
  assert.ok(bases.length > 0, "the commit checked out resolves");
  bases.forEach((base) => {
    const environment = {
      [baseVariable]: base,
      ["GITHUB_EVENT_NAME"]: "merge_group",
      [unknownScopeVariable]: "false",
    };
    assert.deepEqual(
      jobScope({
        changes: changedPathsFor({ environment, root: repositoryRoot }),
        environment,
        root: repositoryRoot,
      }),
      resolveChangeScope({ environment, root: repositoryRoot }),
      base,
    );
  });
});

void test("a push to main saves a missed Session browser key from the quality job", () => {
  // A push to main skips test-node once its merge group tested the tree.
  const job = workflowJob("quality");
  const missed =
    "${{ github.event_name == 'push' && steps.browser.outputs.cache-hit != 'true' }}";
  const lookup = workflowStep(job, "Look up the Session browser");
  assert.equal(lookup.id, "browser");
  assert.equal(lookup.if, "${{ github.event_name == 'push' }}");
  assert.deepEqual(
    cacheConfiguration(job, "Look up the Session browser", restoreCacheAction),
    { ...sessionBrowser, "lookup-only": true },
  );
  const install = workflowStep(job, "Install the Session browser");
  assert.deepEqual([install.if, install.run], [missed, installSessionBrowser]);
  assert.equal(workflowStep(job, "Save the Session browser").if, missed);
  assert.deepEqual(
    cacheConfiguration(job, "Save the Session browser", saveCacheAction),
    sessionBrowser,
  );
});

void test("the quality job alone saves the Session browser, after the install it keys on", () => {
  assert.deepEqual(
    cacheSteps()
      .filter(({ step }) => String(step.uses) === saveCacheAction)
      .filter(
        ({ step }) => requireRecord(step.with).path === sessionBrowser.path,
      )
      .map(({ name }) => name),
    ["quality"],
  );
  const order = [
    "Install dependencies",
    "Look up the Session browser",
    "Install the Session browser",
    "Save the Session browser",
  ];
  assert.deepEqual(stepOrder("quality", order), order);
});

const installWebBrowserAction = "./.github/actions/install-web-browser";

/** The steps of the local action that installs the web browser. */
const installWebBrowserSteps = () => {
  const manifest = `${repositoryRoot}/.github/actions/install-web-browser/action.yml`;
  const action = requireRecord(parse(readFileSync(manifest, "utf8")));
  const runs = requireRecord(action.runs);
  assert.equal(runs.using, "composite");
  assert.ok(Array.isArray(runs.steps));
  return runs.steps.map(requireRecord);
};

void test("the browser shards install the web browser through the bounded local action, before the build", () => {
  // A slow apt mirror held one shard's install for 17 of its 20 minutes
  // (run 51111954753).
  const job = workflowJob("web-e2e");
  const install = workflowStep(job, "Install the web browser");
  assert.deepEqual(
    [install.if, install.uses, install["timeout-minutes"], install.with],
    [
      "${{ matrix.part != 'primitives' }}",
      installWebBrowserAction,
      7,
      undefined,
    ],
  );
  const order = [
    "Install dependencies",
    "Install the web browser",
    "Build the packages under test",
    "Run the browser flows",
  ];
  assert.deepEqual(stepOrder("web-e2e", order), order);
  assert.doesNotMatch(
    String(workflowStep(job, "Build the packages under test").run),
    /playwright install/u,
  );
});

void test("only a push to main saves the web browser, from the quality job", () => {
  // A push to main skips web-e2e once its merge group tested the tree.
  const saves = workflowJobs.flatMap((name) =>
    workflowSteps(workflowJob(name))
      .filter(
        ({ uses, with: inputs }) =>
          uses === installWebBrowserAction && inputs !== undefined,
      )
      .map((step) => [
        name,
        step.name,
        step.if,
        step.with,
        step["timeout-minutes"],
      ]),
  );
  const push = "${{ github.event_name == 'push' }}";
  assert.deepEqual(saves, [
    ["quality", "Save the web browser", push, { save: true }, 7],
  ]);
  const order = [
    "Save the Session browser",
    "Save the web browser",
    "Typecheck and build",
  ];
  assert.deepEqual(stepOrder("quality", order), order);
});

void test("the web browser action keys on the Playwright version and saves only a missed key", () => {
  const [restore, install, save, ...more] = installWebBrowserSteps();
  assert.deepEqual(more, []);
  const cached = "~/.cache/ms-playwright\n~/.cache/web-browser-debs\n";
  const key =
    "web-browser-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/package.json') }}";
  assert.deepEqual(
    [restore?.id, restore?.uses, restore?.with],
    [
      "cache",
      restoreCacheAction,
      { key, "lookup-only": "${{ inputs.save }}", path: cached },
    ],
  );
  const missed = "steps.cache.outputs.cache-hit != 'true'";
  assert.equal(install?.if, `\${{ inputs.save != 'true' || ${missed} }}`);
  assert.deepEqual(
    [save?.if, save?.uses, save?.with],
    [
      `\${{ inputs.save == 'true' && ${missed} }}`,
      saveCacheAction,
      { key: "${{ steps.cache.outputs.cache-primary-key }}", path: cached },
    ],
  );
});

void test("the web browser action bounds each install attempt and retries once", () => {
  const run = String(installWebBrowserSteps()[1]?.run);
  assert.match(run, /for attempt in 1 2; do/u);
  // As root, Playwright runs apt-get itself, so the timeout reaches it.
  assert.match(run, /sudo timeout 3m "\$node" "\$cli" install-deps chromium/u);
  assert.match(
    run,
    /timeout 3m pnpm --filter @maiaos\/web exec playwright install chromium/u,
  );
  // The cached package files seed apt's archive and return for a save.
  assert.match(run, /-exec cp -t \/var\/cache\/apt\/archives \{\} \+/u);
  assert.match(run, /-exec cp -t "\$debs" \{\} \+/u);
  assert.match(run, /exit 1\n$/u);
});

void test("scopes a push against the last passing commit and a merge group against its base, found once", () => {
  const scope = workflowJob("scope");
  const base = workflowStep(scope, "Find the base commit");
  assert.equal(base.id, "base");
  assert.equal(base.run, `${scopeScript} --github-output base base`);
  assert.deepEqual(base.env, {
    ["GITHUB_TOKEN"]: "${{ github.token }}",
    [mergeGroupBaseVariable]: "${{ github.event.merge_group.base_sha }}",
  });
  assert.equal(
    requireRecord(scope.outputs).base,
    "${{ steps.base.outputs.base }}",
  );
  assert.deepEqual(workflowStep(scope, "Decide which jobs run").env, {
    [baseVariable]: "${{ steps.base.outputs.base }}",
  });
  const names = workflowSteps(scope).map(({ name }) => name);
  assert.ok(
    names.indexOf("Install Turborepo") <
      names.indexOf("Find the base commit") &&
      names.indexOf("Find the base commit") <
        names.indexOf("Decide which jobs run"),
  );
});

void test("the jobs that run change-scope read the base the scope job found", () => {
  assert.deepEqual(
    workflowStep(workflowJob("quality"), "Typecheck and build").env,
    { [baseVariable]: pushBase, [unknownScopeVariable]: unknownScope },
  );
  // The Node shards read no diff: their job's condition decides.
  assert.equal(workflowJob("test-node").env, undefined);
  ["lint", "test", "test-web"].forEach((name) => {
    assert.deepEqual(workflowJob(name).env, {
      [baseVariable]: pushBase,
      [unknownScopeVariable]: unknownScope,
    });
  });
});

void test("the scope job installs the root project only: no workspace dependency, no store cache", () => {
  const scope = workflowJob("scope");
  assert.equal(
    workflowStep(scope, "Install Turborepo").run,
    "pnpm install --frozen-lockfile --ignore-scripts --filter .",
  );
  const node = requireRecord(workflowStep(scope, "Install Node.js").with);
  assert.equal(node["package-manager-cache"], false);
  assert.equal(node.cache, undefined);
});

void test("every job that runs change-scope fetches history back to the base", () => {
  workflowJobs.forEach((name) => {
    const runsScope = jobCommands(name).some((command) =>
      command.includes("change-scope.mjs"),
    );
    assert.equal(runsScope, scopedJobs.has(name), name);
    const checkout = requireRecord(
      workflowStep(workflowJob(name), "Check out source").with,
    );
    assert.equal(checkout["persist-credentials"], false, name);
    // The test and static jobs read the whole history, to tell a pull
    // request's own commits (and their trailers) from those it shares with
    // the base. The depth is a plain number: an expression like
    // `cond && 0 || 100` yields 100, since 0 is falsy in a workflow
    // expression.
    const depth = name === "test" || name === "static" ? 0 : 100;
    if (runsScope) assert.equal(checkout["fetch-depth"], depth, name);
  });
  assert.match(
    rootManifest.scripts["check:quality"] ?? "",
    /^pnpm check:static && node scripts\/quality\/change-scope\.mjs turbo run lint typecheck build$/u,
  );
});

void test("the static, lint and quality jobs together run exactly pnpm check:quality", () => {
  assert.equal(
    rootManifest.scripts["check:quality"],
    `pnpm check:static && ${scopeScript} turbo run lint typecheck build`,
  );
  assert.equal(
    workflowStep(workflowJob("static"), "Run the static checks").run,
    "pnpm check:static",
  );
  // The Node lints alone, every other package in the second shard: together
  // every package once.
  assert.deepEqual(
    matrixEntries("lint").map(({ command, shard }) => [shard, command]),
    [
      ["node", `${scopeScript} --include @maiaos/node turbo run lint`],
      [
        "other packages",
        `${scopeScript} --exclude @maiaos/node turbo run lint`,
      ],
    ],
  );
  assert.equal(
    workflowStep(workflowJob("lint"), "Run lint").run,
    "${{ matrix.command }}",
  );
  assert.equal(
    workflowStep(workflowJob("quality"), "Typecheck and build").run,
    `${scopeScript} turbo run typecheck build`,
  );
});

/** A push to main can land two changes at once: it alone measures each commit. */
const growthStepEnvironment = {
  // A pull request's description can accept growth.
  ["GITHUB_TOKEN"]: "${{ github.token }}",
  ["GROWTH_BASE"]:
    "${{ github.event_name == 'push' && github.event.before || 'HEAD^1' }}",
  ["GROWTH_EACH_COMMIT"]:
    "${{ github.event_name == 'push' && '--each-commit' || '' }}",
};

void test("checks the growth budget in a job only the CI result job waits on", () => {
  const growth = workflowJob("growth");
  assert.equal(growth.needs, undefined);
  assert.equal(growth.if, undefined);
  assert.equal(
    requireRecord(workflowStep(growth, "Check out source").with)["fetch-depth"],
    0,
  );
  const step = workflowStep(growth, "Check the growth budget");
  assert.equal(step.if, undefined);
  assert.deepEqual(step.env, growthStepEnvironment);
  assert.match(
    String(step.run),
    /node scripts\/quality\/growth\.mjs --base "\$GROWTH_BASE" \$\{GROWTH_EACH_COMMIT:\+"\$GROWTH_EACH_COMMIT"\}\n/u,
  );
  assert.ok(!String(step.run).includes("--each-commit"), String(step.run));
  workflowJobs.forEach((name) => {
    assert.ok(
      name === "growth" || !jobCommands(name).join("\n").includes("growth.mjs"),
      name,
    );
  });
  jobNames.forEach((name) => {
    const { needs } = workflowJob(name);
    const waits = Array.isArray(needs) ? needs : [needs];
    assert.equal(waits.includes("growth"), name === "result", name);
  });
});

void test("scans the commits for secrets on every event, in a job only the CI result job waits on", () => {
  const scan = workflowJob("secret-scan");
  assert.equal(scan.needs, undefined);
  assert.equal(scan.if, undefined);
  assert.equal(
    requireRecord(workflowStep(scan, "Check out source").with)["fetch-depth"],
    0,
  );
  const steps = workflowSteps(scan);
  steps.forEach((step) => {
    assert.equal(step["continue-on-error"], undefined, String(step.name));
  });
  // One scan per event the workflow starts on: an event without one would
  // pass the job with nothing scanned.
  assert.deepEqual(
    steps.flatMap((step) =>
      String(step.run).includes("--log-opts=") ? [step.if] : [],
    ),
    Object.keys(requireRecord(workflow.on)).map(
      (event) => `\${{ github.event_name == '${event}' }}`,
    ),
  );
  jobNames.forEach((name) => {
    const { needs } = workflowJob(name);
    const waits = Array.isArray(needs) ? needs : [needs];
    assert.equal(waits.includes("secret-scan"), name === "result", name);
  });
});

const contentStepName =
  "Check the added lines for secrets and the files for size";
const subjectStepName = "Check the subject that lands on main";
const identityStepName = "Check the addresses of the commits the change adds";
const trailersStepName =
  "Check the acceptance trailers in the pull request description";

void test("the growth job also guards secrets and file sizes, from the base of each event", () => {
  const growth = workflowJob("growth");
  assert.deepEqual(
    workflowSteps(growth).map(({ name }) => name),
    [
      "Check out source",
      "Install Node.js",
      nodeWriteAccessStep.name,
      "Check the growth budget",
      trailersStepName,
      contentStepName,
      identityStepName,
      subjectStepName,
    ],
  );
  const content = workflowStep(growth, contentStepName);
  // A merge group reads from its base commit, a push from the commit before
  // it, and a pull request from its merge commit's first parent.
  assert.deepEqual(content.env, {
    ["GUARD_BASE"]:
      "${{ github.event_name == 'merge_group' && github.event.merge_group.base_sha || github.event_name == 'push' && github.event.before || 'HEAD^1' }}",
  });
  assert.equal(
    content.run,
    'node scripts/quality/change-guard.mjs content --base "$GUARD_BASE"',
  );
});

void test("the growth job checks the addresses of the commits each event adds, a pull request from its head", () => {
  const step = workflowStep(workflowJob("growth"), identityStepName);
  assert.equal(step.if, "${{ !cancelled() }}");
  assert.deepEqual(step.env, {
    ["IDENTITY_BASE"]:
      "${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event_name == 'merge_group' && github.event.merge_group.base_sha || github.event.before }}",
    ["IDENTITY_HEAD"]:
      "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.event_name == 'merge_group' && github.event.merge_group.head_sha || github.event.after }}",
  });
  assert.match(
    String(step.run),
    /node scripts\/quality\/change-guard\.mjs identity --base "\$IDENTITY_BASE" --head "\$IDENTITY_HEAD"/u,
  );
});

void test("a push's zero before-SHA (a new branch) reads the head commit alone", (context) => {
  const step = workflowStep(workflowJob("growth"), identityStepName);
  const bin = mkdtempSync(`${tmpdir()}/identity-step-`);
  context.after(() => {
    rmSync(bin, { force: true, recursive: true });
  });
  writeFileSync(`${bin}/node`, '#!/bin/sh\necho "$@"\n');
  chmodSync(`${bin}/node`, 0o755);
  const head = "b".repeat(40);
  const argumentsFor = (/** @type {string} */ base) =>
    spawnSync("bash", ["-e", "-c", String(step.run)], {
      encoding: "utf8",
      env: {
        ["IDENTITY_BASE"]: base,
        ["IDENTITY_HEAD"]: head,
        ["PATH"]: `${bin}:${env.PATH ?? ""}`,
      },
    }).stdout.trim();
  const command = "scripts/quality/change-guard.mjs identity";
  assert.equal(
    argumentsFor("0".repeat(40)),
    `${command} --base ${head}^ --head ${head}`,
  );
  const base = "a0".repeat(20);
  assert.equal(argumentsFor(base), `${command} --base ${base} --head ${head}`);
});

void test("a pull request's description repeats the acceptance trailers of its commits, read from the API with the job's token", () => {
  const step = workflowStep(workflowJob("growth"), trailersStepName);
  // A pull request has a description to read; a push and a merge group have
  // none.
  assert.equal(
    step.if,
    "${{ !cancelled() && github.event_name == 'pull_request' }}",
  );
  assert.deepEqual(step.env, { ["GITHUB_TOKEN"]: "${{ github.token }}" });
  assert.equal(
    step.run,
    "node scripts/quality/description-trailers.mjs --base HEAD^1",
  );
  assert.equal(step["continue-on-error"], undefined);
  workflowJobs.forEach((name) => {
    assert.ok(
      name === "growth" ||
        !jobCommands(name).join("\n").includes("description-trailers.mjs"),
      name,
    );
  });
});

void test("the growth job checks the subject, runs each guard unless cancelled and installs no dependency", () => {
  const growth = workflowJob("growth");
  const subject = workflowStep(growth, subjectStepName);
  assert.deepEqual(subject.env, {
    [titleVariable]: "${{ github.event.pull_request.title }}",
  });
  assert.equal(subject.run, "node scripts/quality/change-guard.mjs subject");
  // A failed or overrun step never hides a finding of a later one.
  [workflowStep(growth, contentStepName), subject].forEach((guard) => {
    assert.equal(guard.if, "${{ !cancelled() }}", String(guard.name));
    assert.equal(guard["continue-on-error"], undefined);
  });
  assert.doesNotMatch(
    jobCommands("growth").join("\n"),
    /pnpm|npm|npx|install/u,
    "the checks import Node built-ins only",
  );
});

void test("the CI result job waits on every job but itself and the watchers", () => {
  const expected = jobNames.filter(
    (name) => name !== "result" && !watcherJobs.includes(name),
  );
  assert.deepEqual(expected, workflowJobs);
  assert.deepEqual(
    workflowJob("result").needs,
    expected,
    "a job added to the workflow must be added to the CI result job's needs",
  );
});

void test("the CI result job runs whatever the other jobs did, holds no permission and reads the needs context from its environment", () => {
  const job = workflowJob("result");
  assert.equal(job.name, "CI result");
  assert.equal(job.if, "${{ always() }}");
  assert.equal(job["runs-on"], hosted);
  assert.equal(job["timeout-minutes"], 2);
  assert.deepEqual(job.permissions, {});
  const steps = workflowSteps(job);
  assert.equal(steps.length, 1);
  assert.equal(steps[0]?.uses, undefined, "no action, no checkout");
  assert.deepEqual(steps[0]?.env, { ["NEEDS"]: "${{ toJSON(needs) }}" });
  assert.doesNotMatch(
    String(steps[0]?.run),
    /\$\{\{/u,
    "no expression inside the script",
  );
});

/**
 * Runs the CI result job's script on a needs context, in the shell Actions
 * gives a run step.
 * @param {Readonly<Record<string, { outputs?: Record<string, string>, result: string }>> | string} needs
 */
const runResult = (needs) =>
  spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      String(
        workflowStep(
          workflowJob("result"),
          "Fail unless every job passed or was skipped",
        ).run,
      ),
    ],
    {
      encoding: "utf8",
      env: {
        ["NEEDS"]:
          typeof needs === "string"
            ? needs
            : JSON.stringify(needs, undefined, 2),
        ["PATH"]: env.PATH ?? "",
      },
    },
  );

void test("the CI result job passes when every job succeeded or was skipped, and prints one line per job", () => {
  const passed = runResult({
    ["native-host-macos"]: { outputs: {}, result: "skipped" },
    quality: { outputs: {}, result: "success" },
    scope: {
      outputs: { packages: "true", web: "false" },
      result: "success",
    },
  });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(
    passed.stdout,
    "native-host-macos: skipped\nquality: success\nscope: success\n",
  );
});

void test("the CI result job fails on a failed or cancelled job, and says which", () => {
  ["failure", "cancelled"].forEach((result) => {
    const failed = runResult({
      growth: { outputs: {}, result },
      quality: { outputs: {}, result: "success" },
      test: { outputs: {}, result: "skipped" },
    });
    assert.equal(failed.status, 1, result);
    assert.match(failed.stdout, new RegExp(`^growth: ${result}$`, "mu"));
    assert.match(failed.stdout, /^quality: success$/mu);
    assert.match(failed.stdout, /^::error::/mu);
  });
});

/**
 * Every job the CI result job waits for, each with one result: the scope
 * job's as given, the rest passed, unless `results` names another.
 * @param {string} scope @param {Readonly<Record<string, string>>} [results]
 */
const allJobs = (scope, results = {}) => {
  /** @type {Record<string, string>} */
  const defaults = { scope };
  return Object.fromEntries(
    workflowJobs.map((name) => [
      name,
      { outputs: {}, result: results[name] ?? defaults[name] ?? "success" },
    ]),
  );
};

void test("the CI result job passes on an unknown scope when every other job passed, and says the scope was unknown", () => {
  unknownScopeResults.filter(Boolean).forEach((scope) => {
    const passed = runResult(allJobs(scope));
    assert.equal(passed.status, 0, `${scope}: ${passed.stdout}`);
    assert.match(passed.stdout, new RegExp(`^scope: ${scope}$`, "mu"));
    assert.match(passed.stdout, /^::warning title=Scope unknown::/mu);
  });
  const known = runResult(allJobs("success"));
  assert.equal(known.status, 0, known.stdout);
  assert.doesNotMatch(known.stdout, /::warning/u);
});

void test("the CI result job fails on an unknown scope only for a real failure or a job the scope would have started", () => {
  ["failure", "cancelled"].forEach((scope) => {
    // A real failure still fails.
    const failed = runResult(allJobs(scope, { test: "failure" }));
    assert.equal(failed.status, 1, scope);
    assert.match(failed.stdout, /^::error::/mu);
    // A skipped job that waits for the scope job (someone cancelled the
    // run while the scope job ran) checked nothing: it fails.
    scopeDependents().forEach((name) => {
      const skipped = runResult(allJobs(scope, { [name]: "skipped" }));
      assert.equal(skipped.status, 1, `${scope}: ${name} skipped`);
    });
    // Every job with a condition of its own waits for the scope job.
    const own = workflowJobs.filter(
      (name) =>
        name !== "scope" &&
        !scopeDependents().includes(name) &&
        workflowJob(name).if !== undefined,
    );
    assert.deepEqual(own, []);
  });
  // A known scope still lets a job skip.
  const skipped = runResult(allJobs("success", { test: "skipped" }));
  assert.equal(skipped.status, 0, skipped.stdout);
});

void test("the CI result job finds a failed job in more lines than a pipe holds", () => {
  // The first job failed and the lines exceed a pipe's 64 KiB: a reader that
  // stops at that first line cuts a piped writer off.
  const needs = Object.fromEntries(
    Array.from({ length: 110 }, (_, index) => [
      `job-${String(index).padStart(3, "0")}-${"x".repeat(1000)}`,
      { outputs: {}, result: index === 0 ? "failure" : "success" },
    ]),
  );
  Array.from({ length: 20 }).forEach((_, run) => {
    assert.equal(runResult(needs).status, 1, `run ${String(run)}`);
  });
});

void test("no workflow step pipes into a reader that stops early", () => {
  // A run step's shell sets pipefail. A reader that stops before the end
  // breaks the writer's pipe, so the pipeline fails whatever the reader found.
  const stopsEarly = /\|\s*(?:grep\s+-\w*q|head\b)/u;
  const steps = workflowFiles().flatMap(({ file, parsed }) =>
    Object.entries(requireRecord(parsed.jobs)).flatMap(([job, value]) =>
      workflowSteps(requireRecord(value)).map((step) => ({ file, job, step })),
    ),
  );
  assert.ok(steps.length > 0);
  steps.forEach(({ file, job, step }) => {
    assert.doesNotMatch(
      String(step.run ?? ""),
      stopsEarly,
      `${file}, job ${job}, step "${String(step.name)}": give the reader its input as a here-string (<<<) or let it read to the end`,
    );
  });
});

void test("the CI result job reads a job's result, never an output that is named result", () => {
  const outcome = runResult({
    growth: { outputs: { result: "success" }, result: "failure" },
    scope: { outputs: { result: "failure" }, result: "success" },
  });
  assert.equal(outcome.status, 1);
  assert.match(outcome.stdout, /^growth: failure\nscope: success\n::error::/u);
});

void test("the CI result job fails when the needs context holds no job result", () => {
  ["{}", "", "not json"].forEach((needs) => {
    const outcome = runResult(needs);
    assert.equal(outcome.status, 1, JSON.stringify(needs));
    assert.match(outcome.stdout, /^::error::The needs context held no job/u);
  });
});

void test("each gated job starts on exactly the scope output it needs", () => {
  const scope = workflowJob("scope");
  const outputs = requireRecord(scope.outputs);
  Object.entries(gatedJobs).forEach(([name, output]) => {
    const job = workflowJob(name);
    assert.equal(job.needs, "scope", name);
    assert.equal(job.if, gatedCondition(output), name);
    assert.equal(outputs[output], `\${{ steps.scope.outputs.${output} }}`);
    assert.equal(
      scopeStepLines().filter((line) =>
        line.endsWith(`--github-output ${output} plan`),
      ).length,
      1,
      output,
    );
  });
  assert.equal(workflowStep(scope, "Decide which jobs run").id, "scope");
  assert.deepEqual(scopeStepLines(), [
    `${scopeScript} --github-output packages plan`,
    `${scopeScript} --include @maiaos/node --github-output node plan`,
    `${scopeScript} --include @maiaos/web --github-output web plan`,
    `${scopeScript} --include @maiaos/web --include @maiaos/node --include @maiaos/cli --github-output journey plan`,
    `${scopeScript} --github-output cli plan`,
    `${scopeScript} --github-output desktop plan`,
    `${scopeScript} --github-output native plan`,
  ]);
});

void test("every path list is a plan output of the scope job, and ci.yml passes no path", () => {
  const lists = parseScopeLists(
    readFileSync(new URL("change-scope-paths.json", import.meta.url), "utf8"),
  );
  Object.keys(lists).forEach((output) => {
    assert.equal(
      scopeStepLines().filter((line) =>
        line.endsWith(`--github-output ${output} plan`),
      ).length,
      1,
      output,
    );
  });
  assert.ok(scopeStepLines().every((line) => !line.includes("--path")));
});

void test("the scope job says whether a pushed tree was already tested", () => {
  const scope = workflowJob("scope");
  const name = "Find whether earlier runs already tested the pushed commits";
  const step = workflowStep(scope, name);
  assert.equal(step.id, "tested");
  assert.equal(step.run, `${scopeScript} --github-output tested tested`);
  assert.deepEqual(step.env, {
    [baseVariable]: "${{ steps.base.outputs.base }}",
    ["GITHUB_TOKEN"]: "${{ github.token }}",
  });
  assert.equal(
    requireRecord(scope.outputs).tested,
    "${{ steps.tested.outputs.tested }}",
  );
  const names = workflowSteps(scope).map((candidate) => candidate.name);
  assert.ok(names.indexOf("Find the base commit") < names.indexOf(name));
});

void test("exactly the test jobs carry the tested-tree condition", () => {
  const skipped = Object.keys(gatedJobs).toSorted();
  assert.deepEqual(skipped, [
    "cli-diff",
    "desktop-native",
    "native-host-linux",
    "native-host-macos",
    "release-tarballs",
    "test",
    "test-node",
    "test-web",
    "web-e2e",
  ]);
  // The quality, growth, metrics and result jobs still run on a tested tree.
  [...workflowJobs, "result"].forEach((name) => {
    assert.equal(
      String(workflowJob(name).if).includes("needs.scope.outputs.tested"),
      skipped.includes(name),
      name,
    );
  });
});

void test("a tested tree skips a test job only when the scope job succeeded", () => {
  const scoped = { result: "success", value: "true" };
  Object.keys(gatedJobs).forEach((name) => {
    assert.equal(gateRuns(name, { ...scoped, tested: "true" }), false, name);
    assert.equal(gateRuns(name, { ...scoped, tested: "false" }), true, name);
    assert.equal(
      gateRuns(name, { result: "failure", tested: "true", value: "" }),
      true,
      `${name}: a failed scope job runs the job instead of skipping it`,
    );
  });
  [...qualityJobs, "metrics"].forEach((name) => {
    const state = { ...scoped, tested: "true" };
    assert.equal(gateRuns(name, state), true, name);
  });
});

void test("the Node tests run in nine shards, so a run stays under 8 minutes", () => {
  // The suite holds 33 to 38 minutes of Vitest time, and the hosted runner's
  // speed moves the total by 16%. Seven shards took 5.3 to 9.0 minutes per
  // job with the setup and the build in ten runs of 8 December, so the run
  // missed its 8-minute median even with the browser flows in shards
  // (docs/contributing/testing.mdx#test-shards).
  assert.equal(matrixEntries("test-node").length, 9);
  assert.equal(workflowJob("test-node")["runs-on"], hosted);
  assert.equal(workflowJob("test-node")["timeout-minutes"], 15);
});

void test("the browser flows run in twelve Playwright shards and the primitives beside them", () => {
  // In one job they took 7.8 to 10.2 minutes on 8 December, over the
  // 10-minute limit of a required job: the browser flows held 6.4 of them.
  // Twelve specs held three shards to 6.0 to 7.1 minutes in December; every
  // spec of the web config is 1,002 tests against their 140.
  const job = workflowJob("web-e2e");
  assert.equal(job.name, "Web start-Session E2E (${{ matrix.part }})");
  assert.equal(job["runs-on"], hosted);
  assert.equal(job["timeout-minutes"], 20);
  const entries = matrixEntries("web-e2e");
  const browsers = entries.filter(({ part }) => part !== "primitives");
  assert.deepEqual(
    browsers.map(({ part, shard }) => [part, shard]),
    browsers.map((_, index) => {
      const shard = `${String(index + 1)}/${String(browsers.length)}`;
      return [`browser ${shard}`, shard];
    }),
  );
  assert.equal(browsers.length, 12);
  assert.deepEqual(
    entries.filter(({ part }) => part === "primitives"),
    [{ part: "primitives" }],
  );
});

void test("each web E2E instance runs only its part and names its artifacts", () => {
  const job = workflowJob("web-e2e");
  const flows = workflowStep(job, "Run the browser flows");
  // Every spec of the web config runs: a file list would leave the rest unrun.
  assert.doesNotMatch(String(flows.run), /\.spec\.ts\b/u);
  // The list reporter logs each test's result in the job.
  assert.match(
    String(flows.run),
    /--project=desktop --project=mobile --reporter=list/u,
  );
  assert.equal(flows.if, "${{ matrix.part != 'primitives' }}");
  assert.match(String(flows.run), / --shard=\$\{\{ matrix\.shard \}\}$/u);
  assert.equal(
    workflowStep(job, "Run the agent collaboration primitives").if,
    "${{ matrix.part == 'primitives' }}",
  );
  // Every instance uploads under its own name: upload-artifact refuses a
  // name another instance of the run already took.
  [
    "Keep composer action screenshots",
    "Keep the traces of a failed run",
  ].forEach((name) => {
    assert.match(
      String(requireRecord(workflowStep(job, name).with).name),
      /-\$\{\{ strategy\.job-index \}\}$/u,
      name,
    );
  });
});

/**
 * A step's delegated-cgroup wrapper, from its user-or-system unit choice to
 * its `DelegateSubgroup`. @param {{ run?: unknown }} step
 */
const delegation = (step) => {
  const run = String(step.run);
  const end = "-p DelegateSubgroup=driver";
  return run.slice(
    run.indexOf("if systemctl --user"),
    run.indexOf(end) + end.length,
  );
};

const linuxHostSuites = () =>
  workflowStep(
    workflowJob("native-host-linux"),
    "Run the Skills listing, the lease re-attach, the Terminal restart, the Project setup and the upgrade suite through the real process host",
  );

void test("the primitives part runs the differential suite on the Node and CLI it built", () => {
  // The suite reuses that build: no job, runner or build of its own.
  const steps = workflowSteps(workflowJob("web-e2e"));
  const names = steps.map(({ name }) => name);
  const suite = workflowStep(
    workflowJob("web-e2e"),
    "Run the differential suite against the Node build",
  );
  assert.equal(
    suite.if,
    `\${{ matrix.part == 'primitives' && (${sameRepository}) }}`,
  );
  assert.equal(suite["continue-on-error"], undefined);
  // Its production Node runs Git through the native process host, so it
  // starts in the delegated cgroup the Linux process host job uses.
  assert.match(delegation(suite), /Delegate=yes/u);
  assert.equal(delegation(suite), delegation(linuxHostSuites()));
  assert.match(
    String(suite.run),
    /-- "\$\(command -v node\)" scripts\/quality\/test-diff\.mjs --target node\n$/u,
  );
  assert.ok(
    names.indexOf("Build the packages under test") <
      names.indexOf("Run the differential suite against the Node build"),
  );
});

void test("a change to the differential suite alone starts the job that runs it", () => {
  // The suite's runner, goldens and probe select the tooling scope alone, so
  // the journey plan names them as paths too.
  const globs = listedGlobs("journey");
  [
    "scripts/quality/test-diff.mjs",
    "scripts/quality/fixtures/host-abi-vectors.json",
    "scripts/quality/fixtures/journal-vectors.json",
    "scripts/quality/fixtures/operation-cases.json",
    "services/node/scripts/test-diff-probe.mjs",
  ].forEach((path) => {
    assert.equal(planForPaths({ paths: [path] }, globs).run, true, path);
  });
});

void test("test shards together run exactly the pnpm test gate", () => {
  assert.equal(
    rootManifest.scripts.test,
    "pnpm test:tooling && turbo run test",
  );
  assert.deepEqual(
    matrixEntries("test").map(({ command, shard }) => [shard, command]),
    [
      ["tooling", "pnpm test:tooling"],
      [
        "packages",
        `${scopeScript} --exclude @maiaos/node --exclude @maiaos/web turbo run test`,
      ],
    ],
  );
  const nodeShards = matrixEntries("test-node").map(({ command }) =>
    String(command),
  );
  assert.ok(nodeShards.length > 0);
  nodeShards.forEach((command, index) => {
    assert.equal(
      command,
      `pnpm exec turbo run test --only --filter=@maiaos/node -- --shard=${String(index + 1)}/${String(nodeShards.length)}`,
    );
  });
  const shards = testJobs
    .flatMap((name) => matrixEntries(name))
    .map(({ shard }) => shard);
  assert.equal(new Set(shards).size, shards.length);
});

void test("the web suite runs alone, with two workers that the job's command names", () => {
  // Sized for a suite of 2,720 tests with two workers.
  assert.equal(workflowJob("test-web")["timeout-minutes"], 20);
  assert.equal(workflowJob("test")["timeout-minutes"], 15);
  // Vitest takes VITEST_MAX_WORKERS over the worker count the package script
  // names, and rejects a second `--maxWorkers` on its command line.
  assert.deepEqual(
    matrixEntries("test-web").map(({ command }) => command),
    [
      `VITEST_MAX_WORKERS=2 ${scopeScript} --include @maiaos/web turbo run test`,
    ],
  );
});

void test("the native path plan covers the Linux host job's own inputs", () => {
  const command = String(
    workflowStep(
      workflowJob("native-host-linux"),
      "Build, analyze, fuzz and run every lifecycle scenario",
    ).run,
  );
  const script = /services\/node\/native\/\S+\.sh/u.exec(command)?.[0] ?? "";
  assert.ok(matchesGlob(script, "services/node/native/**"), script);
});

/** The test files, under `services/node`, that the Linux process host job runs through the real helper. */
const linuxHostTestFiles = [
  "src/agents/detection/skills-list.integration.test.ts",
  "src/runtime/process/resource/native-host/lease/attach.integration.test.ts",
  "src/runtime/process/resource/native-host/lease/lease.integration.test.ts",
  "src/session/worktree/setup.integration.test.ts",
  "src/terminal/live/adoption.integration.test.ts",
  "src/testing/restart-session.integration.test.ts",
  "src/testing/kill-restart.integration.test.ts",
  "src/remote/host/unit.integration.test.ts",
];

void test("the Linux process host job requires the real host for exactly its eight suites, and a change to any of them or to Session, approval or storage code runs it", () => {
  const run = String(
    workflowStep(
      workflowJob("native-host-linux"),
      "Run the Skills listing, the lease re-attach, the Terminal restart, the Project setup and the upgrade suite through the real process host",
    ).run,
  ).trim();
  // Set, the flag makes a suite that cannot run fail instead of skip; after
  // the `--` it would reach Vitest as an argument and require nothing.
  const flag = run.indexOf("--setenv=MAIA_NODE_RUN_LINUX_HOST=1");
  assert.ok(flag >= 0 && flag < run.search(/^ +-- /mu), run);
  const listed = /\/vitest" run --maxWorkers=2 (.+)$/u.exec(run)?.[1] ?? "";
  assert.deepEqual(listed.split(" "), linuxHostTestFiles);
  const native = listedGlobs("native");
  [
    ...linuxHostTestFiles.map((file) => {
      assert.ok(existsSync(`${repositoryRoot}/services/node/${file}`), file);
      return `services/node/${file}`;
    }),
    "services/node/src/approval/respond.ts",
    "services/node/src/session/activity/index.ts",
    "services/node/src/storage/database/index.ts",
  ].forEach((path) => {
    assert.equal(planForPaths({ paths: [path] }, native).run, true, path);
  });
});

void test("the native path plan covers root Cargo, toolchain, crates, and terminal screen service", () => {
  const native = listedGlobs("native");
  [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "crates/maia-screen/src/lib.rs",
    "services/node/src/terminal/screen/service.ts",
  ].forEach((path) => {
    assert.equal(planForPaths({ paths: [path] }, native).run, true, path);
  });
});

void test("both native host jobs format-check, clippy, test and release-build maia-screen on the pinned toolchain", () => {
  ["native-host-linux", "native-host-macos"].forEach((name) => {
    const step = workflowStep(
      workflowJob(name),
      "Check and build the Rust terminal screen crate",
    );
    assert.equal(step.if, undefined, name);
    const run = String(step.run);
    assert.ok(run.includes("cargo fmt --check"), name);
    assert.ok(
      run.includes(
        "cargo clippy --workspace --locked --all-targets -- -D warnings",
      ),
      name,
    );
    assert.ok(run.includes("cargo test --workspace --locked"), name);
    assert.ok(
      run.includes("cargo build --release --locked -p maia-screen"),
      name,
    );
  });
});

void test("fails the Linux process host job on a kernel below 6.12 before its checks", (context) => {
  const job = workflowJob("native-host-linux");
  const names = workflowSteps(job).map((step) => step.name);
  assert.ok(
    names.indexOf("Require Linux 6.12 or later") <
      names.indexOf("Build, analyze, fuzz and run every lifecycle scenario"),
  );
  const guard = String(workflowStep(job, "Require Linux 6.12 or later").run);
  const bin = mkdtempSync(`${tmpdir()}/kernel-guard-`);
  context.after(() => {
    rmSync(bin, { force: true, recursive: true });
  });
  const exitFor = (/** @type {string} */ release) => {
    writeFileSync(`${bin}/uname`, `#!/bin/sh\necho ${release}\n`);
    chmodSync(`${bin}/uname`, 0o755);
    return spawnSync("bash", ["-e", "-c", guard], {
      env: { ["PATH"]: `${bin}:${env.PATH ?? ""}` },
    }).status;
  };
  assert.equal(exitFor("6.8.0-147-generic"), 1);
  assert.equal(exitFor("5.15.0-1-generic"), 1);
  assert.equal(exitFor("6.11.9-1-generic"), 1);
  assert.equal(exitFor("6.12.0-1-generic"), 0);
  assert.equal(exitFor("7.0.0-42-generic"), 0);
});

void test("the macOS job runs for every event, a pull request from a fork included", () => {
  const state = { result: "success", value: "true" };
  [true, false].forEach((fork) => {
    assert.equal(gateRuns("native-host-macos", { ...state, fork }), true);
  });
  ["merge_group", "push"].forEach((event) => {
    assert.equal(
      gateRuns("native-host-macos", { ...state, event }),
      true,
      event,
    );
  });
});

void test("a pull request from a fork skips the three steps that can use sudo; every other event runs them", () => {
  // Two steps name sudo (the bubblewrap install among them), the third runs the script that does.
  const privileged = workflowSteps(workflowJob("native-host-linux")).filter(
    ({ run }) => /\bsudo\b|run-linux-host-checks\.sh/u.test(String(run)),
  );
  assert.equal(privileged.length, 3);
  privileged.forEach((step) => {
    const name = String(step.name);
    assert.equal(step.if, `\${{ ${sameRepository} }}`, name);
    assert.equal(
      evaluateCondition(step.if, pullRequestFrom(true), false),
      false,
      name,
    );
    assert.equal(
      evaluateCondition(step.if, pullRequestFrom(false), false),
      true,
      name,
    );
    ["merge_group", "push"].forEach((event) => {
      assert.equal(
        evaluateCondition(step.if, { ["github.event_name"]: event }, false),
        true,
        `${name}, ${event}`,
      );
    });
  });
});

void test("no job but the Linux process host calls sudo, except the Node tests dropping write access from /usr/local/bin and the differential suite's delegated cgroup", () => {
  // The scope job's notice prints the word, and a line that prints calls nothing.
  // The Node tests take a permission away and grant none: Worker MCP refuses
  // the hosted image's world-writable /usr/local/bin. The differential suite
  // starts its Node in the Linux process host's delegated cgroup unit.
  const removesWrite = "sudo chmod -R o-w /usr/local/bin";
  const systemUnit =
    'delegate=(sudo systemd-run --quiet --wait --collect --pipe "--uid=$(id -u)" "--gid=$(id -g)")';
  workflowJobs.forEach((name) => {
    const called = jobCommands(name)
      .flatMap((command) => command.split("\n"))
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("echo "))
      .filter((line) => name !== "test-node" || line !== removesWrite)
      .filter((line) => name !== "web-e2e" || line !== systemUnit);
    assert.ok(
      name === "native-host-linux" || !/\bsudo\b/u.test(called.join("\n")),
      name,
    );
  });
});

void test("the scope job says what a pull request from a fork does not run", () => {
  const notice = workflowStep(
    workflowJob("scope"),
    "Say what a pull request from a fork does not run",
  );
  const fromFork =
    "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository";
  assert.equal(notice.if, `\${{ always() && ${fromFork} }}`);
  assert.equal(evaluateCondition(fromFork, pullRequestFrom(true), false), true);
  assert.equal(
    evaluateCondition(fromFork, pullRequestFrom(false), false),
    false,
  );
  assert.equal(
    evaluateCondition(
      fromFork,
      { ["github.event_name"]: "merge_group" },
      false,
    ),
    false,
  );
  const run = String(notice.run);
  assert.ok(run.includes("::warning ") && run.includes("not run: "), run);
  assert.ok(run.includes("GITHUB_STEP_SUMMARY"), run);
});

/** The native canary workflow. */
const nativeCanary = requireRecord(
  parse(
    readFileSync(
      `${repositoryRoot}/.github/workflows/native-canary.yml`,
      "utf8",
    ),
  ),
);

void test("the native canary runs weekly, holds no secret, and is no required check", () => {
  // `on` parses as the key "on"; no pull request, push or merge group event.
  const events = requireRecord(nativeCanary.on);
  assert.deepEqual(Object.keys(events).sort(), [
    "schedule",
    "workflow_dispatch",
  ]);
  const [schedule] = /** @type {ReadonlyArray<{ cron: string }>} */ (
    events.schedule
  );
  assert.match(schedule?.cron ?? "", /^\d+ \d+ \* \* [0-6]$/u, "weekly");
  assert.deepEqual(nativeCanary.permissions, { contents: "read" });
  assert.doesNotMatch(JSON.stringify(nativeCanary), /secrets\./u);
  assert.ok(!jobNames.includes("native-canary"));
  assert.ok(
    !(
      /** @type {ReadonlyArray<string>} */ (
        workflowJob("result").needs
      ).includes("native-canary")
    ),
    "the required aggregate does not wait for it",
  );
});

/** The native canary's jobs: the weekly canary and the dispatched pinned build. */
const nativeCanaryJobs = requireRecord(nativeCanary.jobs);

/**
 * What a job of the native canary runs: when, where, and each command with
 * whether its failure passes.
 * @param {unknown} value
 */
const canaryJobRun = (value) => {
  const job = requireRecord(value);
  return [
    job.if,
    job["runs-on"],
    workflowSteps(job).flatMap((step) =>
      step.run === undefined ? [] : [[step.run, step["continue-on-error"]]],
    ),
  ];
};

void test("a person can dispatch the native canary as the pinned build", () => {
  assert.deepEqual(
    requireRecord(requireRecord(nativeCanary.on).workflow_dispatch).inputs,
    {
      pinned: {
        default: false,
        description:
          "Run the pinned native gate instead of the latest releases",
        type: "boolean",
      },
    },
  );
});

void test("the pinned dispatch runs the pinned gate alone; the schedule and the default run the canary", () => {
  assert.deepEqual(
    Object.entries(nativeCanaryJobs).map(([name, job]) => [
      name,
      ...canaryJobRun(job),
    ]),
    [
      [
        "native-canary",
        "${{ !inputs.pinned }}",
        hosted,
        [["node scripts/quality/native-canary.mjs", true]],
      ],
      [
        "native-gate-pinned",
        "${{ inputs.pinned }}",
        hosted,
        [
          ["pnpm native:programs", undefined],
          ["pnpm native:gate --all", undefined],
        ],
      ],
    ],
    "the canary reports and never fails its job; the pinned build fails on any failure",
  );
});

void test("a pinned dispatch queues apart from the weekly canary, and no job widens the read-only token", () => {
  assert.deepEqual(nativeCanary.concurrency, {
    "cancel-in-progress": false,
    group:
      "${{ inputs.pinned && format('native-gate-pinned-{0}', github.ref) || 'native-canary' }}",
  });
  Object.entries(nativeCanaryJobs).forEach(([name, job]) => {
    assert.equal(requireRecord(job).permissions, undefined, name);
  });
});

void test("the native canary's jobs use ci.yml's pinned actions", () => {
  const pinned = new Set(
    jobNames.flatMap((name) =>
      workflowJob(name).steps === undefined
        ? []
        : workflowSteps(workflowJob(name)).map((step) => step.uses),
    ),
  );
  Object.values(nativeCanaryJobs).forEach((job) => {
    workflowSteps(requireRecord(job)).forEach(({ uses }) => {
      assert.ok(
        uses === undefined || pinned.has(uses),
        `${String(uses)} as in ci.yml`,
      );
    });
  });
});

/** The publish workflow, whose completion starts canary verification. */
const publish = requireRecord(
  parse(
    readFileSync(`${repositoryRoot}/.github/workflows/publish.yml`, "utf8"),
  ),
);

/** The canary verification workflow. */
const canaryVerify = requireRecord(
  parse(
    readFileSync(
      `${repositoryRoot}/.github/workflows/canary-verify.yml`,
      "utf8",
    ),
  ),
);

void test("canary verification follows each publish, holds no secret, and blocks neither the publish nor a merge", () => {
  const events = requireRecord(canaryVerify.on);
  assert.deepEqual(Object.keys(events).sort(), [
    "workflow_dispatch",
    "workflow_run",
  ]);
  assert.deepEqual(requireRecord(events.workflow_run), {
    branches: ["main"],
    types: ["completed"],
    workflows: [publish.name],
  });
  assert.deepEqual(canaryVerify.permissions, { contents: "read" });
  assert.doesNotMatch(JSON.stringify(canaryVerify), /secrets\./u);
  // Post-publish runs share one queue, so each published canary waits its
  // turn. A dispatch gets a group of its own: GitHub keeps one pending run
  // per group and a newer one replaces it, so a shared group would let a
  // branch dispatch drop a pending post-publish verification.
  assert.deepEqual(canaryVerify.concurrency, {
    "cancel-in-progress": false,
    group:
      "${{ github.event_name == 'workflow_dispatch' && format('canary-verify-dispatch-{0}', github.run_id) || 'canary-verify' }}",
  });
  assert.ok(!jobNames.includes("verify"));
  assert.ok(
    !JSON.stringify(publish).includes("canary-verify"),
    "the publish waits for nothing of it",
  );
});

void test("canary verification is one lean hosted job that runs the shared command and keeps its results", () => {
  assert.deepEqual(Object.keys(requireRecord(canaryVerify.jobs)), ["verify"]);
  const job = requireRecord(requireRecord(canaryVerify.jobs).verify);
  assert.equal(job["runs-on"], hosted);
  assert.ok(Number(job["timeout-minutes"]) < 30);
  const steps = workflowSteps(job);
  assert.ok(
    steps.some(({ run }) =>
      /canary:verify --from "\$FROM" --out "\$OUT" \\\n\s*\$\{STORIES:\+--stories "\$STORIES"\}$/mu.test(
        String(run),
      ),
    ),
  );
  assert.ok(
    steps.every(({ run }) => !String(run ?? "").includes("${{")),
    "a run step reads an input only through the job's environment",
  );
  assert.ok(
    steps.some(({ run }) => String(run).includes("GITHUB_STEP_SUMMARY")),
  );
  assert.ok(
    steps.some(({ uses }) =>
      String(uses).startsWith("actions/upload-artifact@"),
    ),
  );
});

void test("canary verification runs the stories in a cgroup delegated to the job's user, as a user's Node unit does, with no test setting", () => {
  const job = requireRecord(requireRecord(canaryVerify.jobs).verify);
  const run = String(
    workflowStep(job, "Run the stories against the published packages").run,
  );
  assert.match(run, /^sudo systemd-run /u);
  assert.match(run, /"--uid=\$\(id -u\)" "--gid=\$\(id -g\)"/u);
  assert.match(run, /-p Delegate=yes -p DelegateSubgroup=node/u);
  assert.match(run, /-- "\$\(command -v pnpm\)" canary:verify /u);
  assert.doesNotMatch(
    JSON.stringify(canaryVerify),
    /MAIA_TEST_MODE|MAIA_NODE_TEST_|host_authority|--host-authority/u,
  );
});

void test("canary verification runs the default branch's own stories, never a commit an event names", () => {
  const job = requireRecord(requireRecord(canaryVerify.jobs).verify);
  const checkout = requireRecord(workflowStep(job, "Check out source").with);
  assert.equal(checkout.ref, undefined);
  assert.equal(checkout["persist-credentials"], false);
  assert.doesNotMatch(
    JSON.stringify(canaryVerify),
    /workflow_run\.head_|github\.head_ref|pull_request\.head/u,
  );
});

void test("canary verification uses ci.yml's pinned actions", () => {
  const job = requireRecord(requireRecord(canaryVerify.jobs).verify);
  const pinned = new Set(
    jobNames.flatMap((name) =>
      workflowJob(name).steps === undefined
        ? []
        : workflowSteps(workflowJob(name)).map((step) => step.uses),
    ),
  );
  workflowSteps(job).forEach(({ uses }) => {
    assert.ok(
      uses === undefined || pinned.has(uses),
      `${String(uses)} as in ci.yml`,
    );
  });
});

void test("checks both native process hosts on their own operating systems", () => {
  const linux = workflowJob("native-host-linux");
  const macos = workflowJob("native-host-macos");
  assert.equal(linux["runs-on"], hosted);
  assert.equal(macos["runs-on"], "macos-latest");
  assert.match(
    /** @type {string} */ (
      workflowStep(
        linux,
        "Build, analyze, fuzz and run every lifecycle scenario",
      ).run
    ),
    /run-linux-host-checks\.sh/u,
  );
  assert.match(
    /** @type {string} */ (
      workflowStep(
        macos,
        "Run process-resource, ACP Seatbelt and Keychain secret-store tests",
      ).run
    ),
    /vitest run --maxWorkers=2 --testTimeout=30000 src\/runtime\/process\/resource src\/harness\/acp\/seatbelt\.integration\.test\.ts src\/secret-store$/u,
  );
});

void test("the macOS host installs exactly the cone it builds", () => {
  const macos = workflowJob("native-host-macos");
  assert.equal(
    workflowStep(macos, "Install dependencies").run,
    'pnpm install --frozen-lockfile --ignore-scripts --filter "@maiaos/node..."',
  );
  assert.equal(
    workflowStep(macos, "Build the Node with its macOS process host").run,
    "pnpm exec turbo run build --filter=@maiaos/node...",
  );
});

/** The steps the release tarball job shares with the publish workflow's build job, in order. */
const RELEASE_BUILD_STEP = "Build the public packages and the web app";
const releaseTarballSteps = [
  RELEASE_BUILD_STEP,
  "Compile the Linux terminal screen sidecar",
  "Set the release version in every manifest",
  "Pack and verify the tarballs",
  "Check that no test switch reaches the tarballs",
];

/** The publish workflow's build job, which packs and scans the release tarballs. */
const publishBuildJob = () =>
  requireRecord(
    requireRecord(
      parse(
        readFileSync(`${repositoryRoot}/.github/workflows/publish.yml`, "utf8"),
      ),
    ).jobs,
  ).build;

void test("a pull request builds, packs and scans the release tarballs with the publish workflow's own commands", () => {
  const build = requireRecord(publishBuildJob());
  const job = workflowJob("release-tarballs");
  const names = workflowSteps(job).map(({ name }) => String(name));
  assert.deepEqual(
    names.slice(names.indexOf("Install dependencies") + 1),
    releaseTarballSteps,
  );
  releaseTarballSteps.forEach((name) => {
    assert.equal(
      workflowStep(job, name).run,
      workflowStep(build, name).run,
      `"${name}" runs the command of publish.yml's build job`,
    );
    assert.equal(workflowStep(job, name).if, undefined, name);
  });
  // Every test hook compiled out, as in the release; the version is a canary
  // that `prepare` and `verify` accept and that never publishes.
  assert.deepEqual(workflowStep(job, RELEASE_BUILD_STEP).env, {
    ["MAIA_RELEASE_BUILD"]: "1",
    ["MAIA_RELEASE_VERSION"]: "${{ env.VERSION }}",
  });
  assert.deepEqual(requireRecord(job.env), {
    ["ARTIFACTS"]: requireRecord(build.env).ARTIFACTS,
    ["VERSION"]: "0.0.0-canary.1",
  });
  assert.equal(job.permissions, undefined, "it reads no run and no secret");
});

const uploadAction =
  "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9";
const downloadAction =
  "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333";

void test("measures every pull request, merge group and push that changes a package", () => {
  const metrics = workflowJob("metrics");
  // The same condition as the package tests: a change that runs them is
  // measured, on whichever event, so a failing metric stops the pull request.
  assert.equal(
    metrics.if,
    "${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.packages != 'false') }}",
  );
  ["push", "pull_request", "merge_group"].forEach((event) => {
    assert.equal(
      gateRuns("metrics", { event, result: "success", value: "true" }),
      true,
      event,
    );
    assert.equal(
      gateRuns("metrics", { event, result: "success", value: "false" }),
      false,
      `${event}: a change that selects no package is not measured`,
    );
    assert.equal(
      gateRuns("metrics", { event, result: "failure", value: "false" }),
      true,
      `${event}: a failed scope job fails the job instead of skipping it`,
    );
  });
});

void test("the metrics job runs with the full history, in a fixed step order", () => {
  const metrics = workflowJob("metrics");
  assert.equal(metrics["runs-on"], hosted);
  const checkout = requireRecord(
    workflowStep(metrics, "Check out source").with,
  );
  assert.equal(checkout["fetch-depth"], 0, "the baseline is always fetched");
  assert.deepEqual(
    workflowSteps(metrics).map(({ name }) => name),
    [
      "Check out source",
      "Say whether the scope is known",
      "Install pnpm",
      "Install Node.js",
      nodeWriteAccessStep.name,
      "Restore Turborepo cache",
      "Install dependencies",
      "Build the measured packages",
      "Find the metrics baseline",
      "Download the metrics baseline",
      "Measure and compare",
      "Upload the metrics report",
      "Keep this snapshot as the next baseline",
      "Check the Skill bundles against the built help tree",
    ],
  );
});

void test("the metrics job runs the Skill bundle contract against the CLI it built", () => {
  const step = workflowStep(
    workflowJob("metrics"),
    "Check the Skill bundles against the built help tree",
  );
  // After the snapshot steps and whatever they did: it never hides a report.
  assert.equal(step.if, "${{ !cancelled() }}");
  assert.deepEqual(String(step.run).trim().split("\n"), [
    "test -f apps/cli/dist/bin/maia.mjs",
    "node --import ./scripts/lib/test-environment.mjs --test --test-concurrency=2 scripts/quality/hps0-skill-bundle-contract.test.mjs",
  ]);
});

void test("builds what the metrics read and looks up the baseline artifact", () => {
  const metrics = workflowJob("metrics");
  assert.equal(
    workflowStep(metrics, "Build the measured packages").run,
    `pnpm ${buildArguments().join(" ")}`,
  );
  const find = workflowStep(metrics, "Find the metrics baseline");
  assert.equal(find.run, "node scripts/metrics/history/history.mjs baseline");
  assert.deepEqual(find.env, { ["GITHUB_TOKEN"]: "${{ github.token }}" });
  const download = workflowStep(metrics, "Download the metrics baseline");
  assert.equal(download.uses, downloadAction);
  assert.equal(download.if, `steps.${String(find.id)}.outputs.run-id != ''`);
  assert.equal(
    requireRecord(download.with)["run-id"],
    `\${{ steps.${String(find.id)}.outputs.run-id }}`,
  );
});

void test("compares with the downloaded snapshot of the baseline", () => {
  const metrics = workflowJob("metrics");
  const download = requireRecord(
    workflowStep(metrics, "Download the metrics baseline").with,
  );
  assert.equal(download.name, baselineArtifactName);
  assert.equal(download.path, `${metricsDirectory}/baseline`);
  assert.deepEqual(workflowStep(metrics, "Measure and compare").env, {
    ["BASELINE_SHA"]: "${{ steps.baseline.outputs.sha }}",
    // A pull request's description can accept a metric.
    ["GITHUB_TOKEN"]: "${{ github.token }}",
  });
});

/**
 * The commands the "Measure and compare" step runs, for an event and a
 * baseline, with `pnpm` replaced by a stub that prints its arguments.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ baseline: string; event: string }>} input
 */
const measureCommands = (context, { baseline, event }) => {
  const bin = mkdtempSync(`${tmpdir()}/metrics-step-`);
  context.after(() => {
    rmSync(bin, { force: true, recursive: true });
  });
  writeFileSync(`${bin}/pnpm`, '#!/bin/sh\necho "pnpm $*"\n');
  chmodSync(`${bin}/pnpm`, 0o755);
  const result = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      String(workflowStep(workflowJob("metrics"), "Measure and compare").run),
    ],
    {
      encoding: "utf8",
      env: {
        ["BASELINE_SHA"]: baseline,
        ["GITHUB_EVENT_NAME"]: event,
        ["PATH"]: `${bin}:${env.PATH ?? ""}`,
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n").filter((line) => line.startsWith("pnpm "));
};

void test("a pull request counts the trailers of its own commits, a push and a merge group those of the pushed commit", (context) => {
  const snapshot = `.artifacts/metrics/baseline/${"a".repeat(40)}.json`;
  const suites = "--suite size,health,startup";
  // The pull request size check failed when the baseline could not judge the
  // CLI size; every comparison keeps that rule.
  const size =
    "--require cli.standalone.bytes,package.pack.bytes[@maiaos/cli],package.pack.unpacked_bytes[@maiaos/cli],package.pack.files[@maiaos/cli]";
  // A pull request's merge commit has the base tip as its first parent, so
  // HEAD^1 leaves out what the base branch already holds.
  [
    ["pull_request", "HEAD^1"],
    ["push", "HEAD^"],
    ["merge_group", "HEAD^"],
  ].forEach(([event = "", since = ""]) => {
    assert.deepEqual(
      measureCommands(context, { baseline: "a".repeat(40), event }),
      [
        `pnpm metrics:compare --snapshot ${snapshot} ${suites} --accepted-since ${since} ${size}`,
      ],
      `${event} with a baseline`,
    );
    assert.deepEqual(
      measureCommands(context, { baseline: "", event }),
      [
        `pnpm metrics:compare --base ${since} ${suites} --accepted-since ${since} ${size}`,
      ],
      `${event} without a baseline measures what it is compared with`,
    );
  });
});

void test("every comparison in the workflow names one suite list", () => {
  // A maintainer's pre-merge script reads the suites this way and stops
  // unless it finds a single list.
  const suites = readFileSync(
    `${repositoryRoot}/.github/workflows/ci.yml`,
    "utf8",
  )
    .split("\n")
    .flatMap((line) => {
      const list = /.*--suite ([a-z,]*) --accepted-since.*/u.exec(line)?.[1];
      return list === undefined ? [] : [list];
    });
  assert.ok(suites.length >= 2, "the snapshot and the base forms");
  assert.deepEqual([...new Set(suites)], ["size,health,startup"]);
});

void test("the package tests compare no metric and read no workflow run: the metrics job checks the CLI size", () => {
  const packageTests = workflowJob("test");
  assert.equal(packageTests.permissions, undefined);
  assert.doesNotMatch(
    JSON.stringify(packageTests),
    /metrics:compare|metrics-baseline|history\.mjs|download-artifact/u,
  );
});

void test("only a push to main keeps its snapshot as the next baseline", () => {
  const metrics = workflowJob("metrics");
  const keep = workflowStep(metrics, "Keep this snapshot as the next baseline");
  assert.equal(keep.uses, uploadAction);
  // No status function: the step still waits for every step before it to pass.
  assert.equal(keep.if, "${{ github.event_name == 'push' }}");
  ["push", "pull_request", "merge_group"].forEach((event) => {
    assert.equal(
      evaluateCondition(keep.if, { ["github.event_name"]: event }, false),
      event === "push",
      event,
    );
  });
  assert.deepEqual(requireRecord(keep.with), {
    ["if-no-files-found"]: "error",
    ["include-hidden-files"]: false,
    name: baselineArtifactName,
    overwrite: true,
    path: `${metricsDirectory}/\${{ github.sha }}.json`,
    ["retention-days"]: 90,
  });
});

void test("every run keeps its metrics report, and the root scripts run the collector and the comparison", () => {
  const metrics = workflowJob("metrics");
  const report = workflowStep(metrics, "Upload the metrics report");
  assert.equal(report.uses, uploadAction);
  assert.equal(report.if, "always()");
  assert.equal(
    requireRecord(report.with).name,
    "maia-metrics-report-${{ github.sha }}-${{ github.run_attempt }}",
    "a re-run uploads its own report",
  );
  assert.equal(
    rootManifest.scripts.metrics,
    "node scripts/metrics/collect/collect.mjs",
  );
  assert.equal(
    rootManifest.scripts["metrics:compare"],
    "node scripts/metrics/compare/compare.mjs",
  );
});

/**
 * The CLI differential suite's cells: the targets the JavaScript build ships
 * to besides Linux x64. arm64 Linux waits for a linux-arm64 process host.
 */
const cliDiffCells = [{ runner: "macos-15", target: "darwin-arm64" }];
const canaryWorkflow = requireRecord(
  parse(
    readFileSync(
      `${repositoryRoot}/.github/workflows/canary-update.yml`,
      "utf8",
    ),
  ),
);

void test("the CLI differential suite runs the Node build's suite on macOS, without sudo", () => {
  const job = workflowJob("cli-diff");
  assert.equal(job.name, "CLI differential suite (${{ matrix.target }})");
  assert.equal(job["runs-on"], matrixRunner);
  assert.deepEqual(
    requireRecord(requireRecord(job.strategy).matrix).include,
    cliDiffCells,
  );
  assert.equal(requireRecord(job.strategy)["fail-fast"], false);
  const run = workflowStep(
    job,
    "Run the differential suite against the Node build",
  );
  assert.equal(run.if, undefined);
  assert.equal(
    run.run,
    "umask 022\nnode scripts/quality/test-diff.mjs --target node\n",
  );
  assert.equal(
    workflowStep(job, "Build the Node and the CLI").run,
    "pnpm exec turbo run build --filter=@maiaos/node --filter=@maiaos/cli",
  );
  // A pull request from a fork runs it too: no step needs a privilege.
  assert.doesNotMatch(jobCommands("cli-diff").join("\n"), /\bsudo\b/u);
});

void test("a pull request runs the CLI differential suite only for a change to the CLI, the suite or this workflow", () => {
  const globs = listedGlobs("cli");
  const runs = (/** @type {ReadonlyArray<string>} */ paths) =>
    planForPaths({ paths: [...paths] }, globs).run;
  [
    "apps/cli/src/main.ts",
    "scripts/quality/test-diff.mjs",
    "scripts/quality/fixtures/operation-cases.json",
    "services/node/scripts/test-diff-probe.mjs",
    "scripts/lib/temporary-directory.mjs",
    "scripts/lib/git-fixture-environment.mjs",
    "packages/protocol/src/local-node/profile-location/profile-location.ts",
    ".github/workflows/ci.yml",
  ].forEach((path) => {
    assert.equal(runs([path]), true, path);
  });
  [
    "apps/web/src/main.ts",
    "services/node/src/main.ts",
    "apps/cli/README.md",
    "docs/contributing/testing.mdx",
  ].forEach((path) => {
    assert.equal(runs([path]), false, path);
  });
});

void test("the daily workflow runs the same CLI differential suite on every cell, whatever changed", () => {
  const triggers = requireRecord(canaryWorkflow.on);
  assert.ok("schedule" in triggers);
  const nightly = requireRecord(requireRecord(canaryWorkflow.jobs)["cli-diff"]);
  const job = workflowJob("cli-diff");
  // No scope, no condition: every scheduled run runs every cell.
  assert.equal(nightly.needs, undefined);
  assert.equal(nightly.if, undefined);
  const { steps: nightlySteps, ...nightlyRest } = nightly;
  const { if: _if, needs: _needs, steps, ...rest } = job;
  assert.deepEqual(nightlyRest, rest);
  // The same steps but the scope notice, which needs the scope job.
  assert.deepEqual(
    nightlySteps,
    workflowSteps({ steps }).filter(({ uses }) => uses !== unknownScopeAction),
  );
});

const desktopTestStep = () =>
  workflowStep(workflowJob("desktop-native"), "Test the Desktop crate");

/** Each `#[test]` function's name in Rust `source`, past other attributes and comments. @param {string} source */
const rustTests = (source) =>
  source
    .split("\n")
    .map((line) => line.trim())
    .reduce(
      (
        /** @type {{ names: ReadonlyArray<string>; open: boolean }} */ state,
        line,
      ) => {
        if (line === "#[test]") return { ...state, open: true };
        if (!state.open || line === "" || /^(?:#\[|\/\/)/u.test(line))
          return state;
        const name = /^(?:pub(?:\([a-z]*\))? )?fn ([a-z0-9_]+)\(/u.exec(
          line,
        )?.[1];
        return {
          names: name === undefined ? state.names : [...state.names, name],
          open: false,
        };
      },
      { names: [], open: false },
    ).names;

/** The profile config tests the Desktop crate job requires, as its step lists them. */
const requiredDesktopTests = () =>
  (/for name in ([^;]*); do/u.exec(String(desktopTestStep().run))?.[1] ?? "")
    .split(" ")
    .filter(Boolean);

void test("the Desktop crate job requires each test of the profile config module, and no other", () => {
  assert.deepEqual(
    rustTests(
      '#[test]\n#[ignore = "later"]\n// why\n\npub fn alpha() {}\n    #[test]\n    fn beta() {}\n',
    ),
    ["alpha", "beta"],
  );
  const source = readFileSync(
    new URL(
      "../../apps/desktop/src-tauri/src/profile/profile_config.rs",
      import.meta.url,
    ),
    "utf8",
  );
  assert.deepEqual(
    requiredDesktopTests().toSorted(),
    rustTests(source).toSorted(),
  );
});

void test("the Desktop crate job builds the real web export before Cargo and writes no stand-in", () => {
  const runs = workflowSteps(workflowJob("desktop-native")).map(({ run }) =>
    String(run ?? ""),
  );
  const renderer = runs.findIndex((run) =>
    run.includes("pnpm --filter @maiaos/desktop build:renderer"),
  );
  const cargo = runs.findIndex((run) => run.includes("cargo test"));
  assert.ok(renderer !== -1 && renderer < cargo, "the export comes first");
  assert.ok(
    runs.every((run) => !run.includes("apps/web/out")),
    "no step writes the export itself",
  );
});

/** A cargo log line for each named profile config test that passed. @param {ReadonlyArray<string>} names */
const passedTests = (names) =>
  names.map((name) => `test profile::profile_config::tests::${name} ... ok`);

/** The Desktop test step's exit status with a stand-in `cargo` in `bin` that prints `output`. @param {string} bin @param {ReadonlyArray<string>} output */
const desktopStepStatus = (bin, output) =>
  spawnSync("bash", ["-e", "-c", String(desktopTestStep().run)], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    encoding: "utf8",
    env: {
      ["CARGO_OUTPUT"]: output.join("\n"),
      ["PATH"]: `${bin}:${env.PATH ?? ""}`,
      ["RUNNER_TEMP"]: bin,
    },
  }).status;

void test("the Desktop crate job passes only when each listed test passed, and none was ignored", (context) => {
  const bin = mkdtempSync(`${tmpdir()}/desktop-tests-`);
  context.after(() => {
    rmSync(bin, { force: true, recursive: true });
  });
  writeFileSync(`${bin}/cargo`, '#!/bin/sh\nprintf "%s\\n" "$CARGO_OUTPUT"\n');
  chmodSync(`${bin}/cargo`, 0o755);
  const status = (/** @type {ReadonlyArray<string>} */ output) =>
    desktopStepStatus(bin, output);
  const names = requiredDesktopTests();
  assert.ok(names.length >= 7, names.join(", "));
  assert.equal(status(passedTests(names)), 0);
  const [first = "", ...rest] = names;
  assert.equal(status(passedTests(rest)), 1, "one listed test did not run");
  // The same count of passes, one from another test, still fails.
  assert.equal(status(passedTests([...rest, "another_test"])), 1);
  const ignored = `test profile::profile_config::tests::${first} ... ignored`;
  assert.equal(status([...passedTests(rest), ignored]), 1);
  // Every listed test passed, and cargo ignored another, with or without a reason.
  const extra = `test profile::profile_config::tests::extra ... ignored`;
  assert.equal(status([...passedTests(names), extra]), 1);
  assert.equal(status([...passedTests(names), `${extra}, later`]), 1);
});
