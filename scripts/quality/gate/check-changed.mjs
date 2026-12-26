import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { makeTemporaryDirectory } from "../../lib/temporary-directory.mjs";
import {
  describeScope,
  filteredTurboArguments,
  listWorkspacePackages,
  localChangedPaths,
  ownChangedPaths,
  runGit,
  scopeForPaths,
  selectPackages,
} from "../change-scope.mjs";
import {
  plannedRelatedTestFiles,
  testsOf,
  vitestPackages,
} from "../gate-checks/related-tests.mjs";
import { summarizeFlag, turboRunVerdict } from "../turbo/turbo-run.mjs";

import { assertPrivateInstall } from "./gate-install.mjs";
import { assertMemoryFloor } from "./gate-memory.mjs";
import { runStamped } from "./gate-stamp.mjs";

export { ownChangedPaths } from "../change-scope.mjs";

/**
 * The local gate runs the checks that a change since the base can affect.
 * Every change runs the format, policy and growth checks. Package changes add the tooling tests and Turborepo
 * lint, typecheck, build and test for the affected packages and their
 * dependents. A change to scripts that no package task reaches runs the
 * tooling lint, typecheck and tests, and no package task; a script a package
 * reaches adds the packages that reach it. Every change CI's Metrics job
 * measures adds its exact metrics (size and health) against the merge base,
 * with the CLI size it requires and the change's own Metrics-Accepted
 * trailers. Root changes run every check.
 * Package tests get a throwaway MAIA_HOME. `pnpm check` stays the full gate,
 * and a push to main tests every package after a change to the tooling
 * alone. A pass on a clean tree leaves a stamp (gate-stamp.mjs) that lets a
 * push of that tree skip the hook's checks. The gate refuses a host with too
 * little available memory before its first check (gate-memory.mjs).
 *
 * `--quick` is what the pre-push hook runs: the checks that build no package
 * (format of the changed files, the policies, the tooling lint and typecheck
 * when a script changed, the tests related to the change from source, at most
 * a cap of them (related-tests.mjs), the growth budget). It takes no
 * host lock and reads no memory floor, so pushes never queue behind one
 * another. A pass on a clean tree leaves the same stamp, so the push that
 * follows does not run the quick checks a second time. CI runs every check,
 * the quick ones included, and is the gate a change must pass to merge.
 */

/** @typedef {import("../change-scope.mjs").ChangeScope} ChangeScope */
/** @typedef {import("../change-scope.mjs").PackageSelection} PackageSelection */

/**
 * The inputs of a plan. `quick` plans the checks that build no package.
 * `since` is the commit the changed paths start from, when not the base.
 * `ownPaths` are the changed paths that differ from the
 * base; the checks that read one file at a time use them when given.
 * `toolingTestConcurrency` reads the tooling tests' concurrency as they
 * start; without it they run at the `test:tooling` script's own.
 * @typedef {Readonly<{
 *   base: string;
 *   changedPaths: ReadonlyArray<string>;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   ownPaths?: ReadonlyArray<string>;
 *   quick?: boolean;
 *   root: string;
 *   scope: ChangeScope;
 *   since?: string;
 *   toolingTestConcurrency?: () => number;
 * }>} GateInput
 */

/**
 * `atStart`, when present, gives the step to run in this one's place as it
 * starts, for a step that reads the host's state then. `turboRun` marks a
 * Turborepo run, which passes on its run summary as well as its exit code.
 * @typedef {Readonly<{
 *   arguments: ReadonlyArray<string>;
 *   atStart?: () => GateStep;
 *   command: string;
 *   environment?: Readonly<NodeJS.ProcessEnv>;
 *   name: string;
 *   turboRun?: true;
 * }>} GateStep
 */

const prettierPattern =
  /\.(?:cjs|cts|js|json|jsonc|md|mdx|mjs|mts|ts|tsx|txt|ya?ml)$/u;
const maximumFormatPaths = 400;
const usage =
  "Usage: pnpm check:changed [--base <ref>] [--since <ref>] [--quick] [--dry-run]";

/** @param {string} root @param {string} name */
const binary = (root, name) => join(root, "node_modules", ".bin", name);

/** Files the fast gate and the pre-commit hook check with Prettier. @param {string} path */
export const isFormatCheckedPath = (path) =>
  path !== "pnpm-lock.yaml" && prettierPattern.test(path);

/** @typedef {Readonly<{ base?: string; dryRun: boolean; quick?: boolean; since?: string }>} GateOptions */

/** @type {GateOptions} */
const defaultGateOptions = { dryRun: false };

/**
 * `--base` is the change's base; `--since` narrows the checks to what
 * changed after a later commit, while the growth budget still measures the
 * whole change.
 * @param {ReadonlyArray<string>} arguments_
 * @param {GateOptions} [parsed]
 * @returns {GateOptions}
 */
export const parseGateArguments = (arguments_, parsed = defaultGateOptions) => {
  const [option, value, ...rest] = arguments_;
  if (option === undefined) return parsed;
  if (option === "--dry-run") {
    return parseGateArguments(arguments_.slice(1), { ...parsed, dryRun: true });
  }
  if (option === "--quick") {
    return parseGateArguments(arguments_.slice(1), { ...parsed, quick: true });
  }
  if (
    (option === "--base" || option === "--since") &&
    value !== undefined &&
    !value.startsWith("-")
  ) {
    return parseGateArguments(rest, { ...parsed, [option.slice(2)]: value });
  }
  throw new Error(`Unknown arguments: ${arguments_.join(" ")}\n${usage}`);
};

/** The remote main when this clone has one, else the local main. @param {string} root */
export const defaultBase = (root) =>
  runGit(root, ["rev-parse", "--verify", "--quiet", "origin/main"]).status === 0
    ? "origin/main"
    : "main";

/**
 * Prettier over the changed files that differ from the base. A root change (the Prettier version or
 * ignore file, for example) or a path count above the limit checks the whole
 * repository instead; the quick checks leave a root change's whole-repository
 * pass to CI, which formats everything on every run. A change whose files
 * Git cannot list checks the whole repository in either mode, and a change
 * with no formatted file has no step: Prettier given no file checks nothing.
 * @param {GateInput} input
 * @returns {ReadonlyArray<GateStep>}
 */
const formatSteps = ({
  changedPaths,
  ownPaths = changedPaths,
  quick = false,
  root,
  scope,
}) => {
  const paths = ownPaths.filter(
    (path) => isFormatCheckedPath(path) && existsSync(join(root, path)),
  );
  const everything =
    scope.kind === "all" && (!quick || changedPaths.length === 0);
  if (everything || paths.length > maximumFormatPaths) {
    return [{ arguments: ["format:check"], command: "pnpm", name: "format" }];
  }
  return paths.length === 0
    ? []
    : [
        {
          arguments: [
            "--check",
            "--ignore-unknown",
            "--no-error-on-unmatched-pattern",
            ...paths,
          ],
          command: binary(root, "prettier"),
          name: `format (${String(paths.length)} changed file(s))`,
        },
      ];
};

/**
 * Lint and typecheck reuse caches in node_modules/.cache. A type-aware rule
 * can miss a type change in another file; CI starts with no ESLint cache.
 */
const eslintCache = [
  "--cache",
  "--cache-location",
  "node_modules/.cache/eslint/",
  "--cache-strategy",
  "content",
];

const lintedScript = /^scripts\/.+\.(?:[cm]?[jt]sx?)$/u;

/** ESLint's cache hashes config and plugin IDs, not rule source under `scripts/eslint/`. @param {string} path */
const changesRuleCode = (path) => path.startsWith("scripts/eslint/");

/** A change to the ESLint configuration or to a rule can fail any script. @param {string} path */
const changesLintRules = (path) =>
  path === "eslint.config.mjs" || changesRuleCode(path);

/**
 * ESLint over the scripts. The quick checks lint the changed scripts alone,
 * which a fresh worktree's empty cache does in seconds; CI lints them all.
 * A change to the rules lints them all here too, and rule code edits bypass
 * the ESLint cache so unchanged scripts re-run against the new rule source.
 * @param {GateInput} input
 * @returns {ReadonlyArray<GateStep>}
 */
const toolingLintSteps = ({
  changedPaths,
  ownPaths = changedPaths,
  quick = false,
  root,
}) => {
  const uncached = changedPaths.some((path) => changesRuleCode(path));
  const options = ["--max-warnings", "0", ...(uncached ? [] : eslintCache)];
  const command = binary(root, "eslint");
  if (!quick || changedPaths.some((path) => changesLintRules(path))) {
    return [
      { arguments: ["scripts", ...options], command, name: "tooling lint" },
    ];
  }
  const paths = ownPaths.filter(
    (path) => lintedScript.test(path) && existsSync(join(root, path)),
  );
  return paths.length === 0
    ? []
    : [
        {
          arguments: [...paths, "--no-warn-ignored", ...options],
          command,
          name: `tooling lint (${String(paths.length)} changed file(s))`,
        },
      ];
};

/** @param {GateInput} input @returns {ReadonlyArray<GateStep>} */
const toolingSteps = (input) => [
  ...toolingLintSteps(input),
  {
    arguments: [
      "--project",
      "scripts/tsconfig.json",
      "--noEmit",
      "--incremental",
      "--tsBuildInfoFile",
      "node_modules/.cache/tsc/tooling.tsbuildinfo",
    ],
    command: binary(input.root, "tsc"),
    name: "tooling typecheck",
  },
];

/** A check that is one Node script under scripts/quality. @param {string} root @param {string} script @param {string} name @returns {GateStep} */
const qualityScript = (root, script, name) => ({
  arguments: [join(root, "scripts/quality", script)],
  command: process.execPath,
  name,
});

const policyScripts = [
  ["lint-policy/lint-policy.mjs", "lint policy"],
  ["documentation/documentation-policy.mjs", "documentation policy"],
  ["documentation/documentation-contract.mjs", "documentation contract"],
  ["registry/registry-parity.mjs", "registry parity"],
  ["cli/cli-grammar.mjs", "cli grammar"],
  ["cli/cli-qualification.mjs", "cli qualification"],
  ["cli/headless-surface.mjs", "headless surface"],
  ["gate-checks/path-references.mjs", "path references"],
  ["arch/environment-variables.mjs", "environment variables"],
  ["registry/add-harness.mjs", "add harness"],
  ["test-policy/test-quarantine.mjs", "test quarantine"],
  ["test-policy/known-test-failures.mjs", "known test failures"],
  ["shrink/shrink-only.mjs", "shrink-only baselines"],
  ["shrink/type-escapes.mjs", "type escapes"],
];

/** @param {GateInput} input @returns {ReadonlyArray<GateStep>} */
const policySteps = (input) => [
  ...formatSteps(input),
  ...policyScripts.map(([script = "", name = ""]) =>
    qualityScript(input.root, script, name),
  ),
  {
    arguments: [
      join(input.root, "scripts/quality/arch/catalog-lock.mjs"),
      "--check",
    ],
    command: process.execPath,
    name: "catalog lock",
  },
];

/** The CLI size CI's Metrics job requires a verdict for (`SIZE_METRICS`; guardrails.test.mjs keeps them equal). */
const requiredSizeMetrics =
  "cli.standalone.bytes,package.pack.bytes[@maiaos/cli],package.pack.unpacked_bytes[@maiaos/cli],package.pack.files[@maiaos/cli]";

/**
 * CI's Metrics job for the exact suites: this checkout against the merge
 * base, which the step reads as it starts, counting the trailers of the
 * commits after it. Startup wall time stays out: CI trends it, never judges it.
 * @param {string} root @param {string} base @returns {GateStep}
 */
const exactMetricsStep = (root, base) => {
  /** @param {string} from @returns {GateStep} */
  const against = (from) => ({
    arguments: [
      join(root, "scripts/metrics/compare/compare.mjs"),
      "--base",
      from,
      "--accepted-since",
      from,
      "--suite",
      "size,health",
      "--require",
      requiredSizeMetrics,
    ],
    command: process.execPath,
    name: "exact metrics",
  });
  return {
    ...against(base),
    atStart: () => {
      const mergeBase = runGit(root, ["merge-base", "HEAD", base]);
      return against(mergeBase.status === 0 ? mergeBase.stdout.trim() : base);
    },
  };
};

/** Last, so a budget overrun never hides a failing check. @param {string} root @param {string} base @returns {GateStep} */
const growthStep = (root, base) => ({
  arguments: [join(root, "scripts/quality/growth.mjs"), "--base", base],
  command: process.execPath,
  name: "growth budget",
});

/**
 * A Vitest package with more test files than this runs its related tests in
 * the full gate and its whole suite in CI alone. A Node Vitest file takes
 * 1.5 to 4 s on a loaded host (related-tests.mjs), so 500 take 6 to 17
 * minutes on two workers: most of the 20 a gate may hold the host lock.
 */
export const ciSuiteFiles = 500;

/**
 * The workspace packages whose Vitest suite has more than `ciSuiteFiles`
 * test files, so the full gate leaves their `test` task to CI.
 * @param {string} root @returns {ReadonlyArray<string>}
 */
export const ciOnlySuites = (root) => {
  const tracked = runGit(root, ["ls-files", "-z"])
    .stdout.split("\0")
    .filter(Boolean);
  const tests = tracked
    .filter((path) => /\.test\.[cm]?[jt]sx?$/u.test(path))
    .map((path) => ({ builtCode: false, distance: 0, path }));
  return vitestPackages(root, tracked)
    .filter((suite) => testsOf(suite, tests).length > ciSuiteFiles)
    .map(({ directory }) => {
      const manifest = /** @type {{ name: string }} */ (
        JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"))
      );
      return manifest.name;
    });
};

/**
 * A Turborepo run of `tasks` over the packages `filters` name, judged on its
 * run summary as well as its exit code.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; filters: ReadonlyArray<string>; name: string; root: string; tasks: ReadonlyArray<string> }>} run
 * @returns {GateStep}
 */
const turboStep = ({ environment, filters, name, root, tasks }) => ({
  arguments: [
    "run",
    ...tasks,
    ...(environment.MAIA_GATE_CONCURRENCY === undefined
      ? []
      : [`--concurrency=${environment.MAIA_GATE_CONCURRENCY}`]),
    summarizeFlag,
    "--output-logs=errors-only",
    ...filters,
  ],
  command: binary(root, "turbo"),
  environment,
  name,
  turboRun: true,
});

/**
 * The package tasks: lint, typecheck and build for the selected packages,
 * then the tests of those whose suite the full gate runs. A suite that
 * `ciOnlySuites` names runs in CI, and the gate runs its related tests.
 * @param {GateInput} input @param {ReadonlyArray<string>} ciOnly
 * @returns {ReadonlyArray<GateStep>}
 */
const packageSteps = (input, ciOnly) => {
  const selection = selectPackages(input.scope, {
    allNames: [],
    exclude: [],
    include: [],
  });
  const left = selection.all
    ? ciOnly
    : ciOnly.filter((name) => selection.names.includes(name));
  const run = {
    environment: input.environment,
    filters: filteredTurboArguments([], selection),
    root: input.root,
  };
  if (left.length === 0) {
    const tasks = ["lint", "typecheck", "build", "test"];
    return [
      turboStep({ ...run, name: `packages: ${tasks.join(", ")}`, tasks }),
    ];
  }
  const tasks = ["lint", "typecheck", "build"];
  return [
    turboStep({ ...run, name: `packages: ${tasks.join(", ")}`, tasks }),
    ...testedPackages(input, selection, left),
    relatedTestStep(input),
  ];
};

/**
 * The `test` task of the selected packages but `left`, when any remain.
 * @param {GateInput} input @param {PackageSelection} selection @param {ReadonlyArray<string>} left
 * @returns {ReadonlyArray<GateStep>}
 */
const testedPackages = (input, selection, left) => {
  const filters = selection.all
    ? left.map((name) => `--filter=!${name}`)
    : selection.names
        .filter((name) => !left.includes(name))
        .map((name) => `--filter=${name}`);
  if (!selection.all && filters.length === 0) return [];
  return [
    turboStep({
      environment: input.environment,
      filters,
      name: `packages: test (${left.join(", ")} in CI, related tests here)`,
      root: input.root,
      tasks: ["test"],
    }),
  ];
};

/** Whether the change touches the scripts, so their lint and typecheck run. @param {ChangeScope} scope */
const touchesTooling = (scope) =>
  scope.kind === "all" ||
  scope.kind === "tooling" ||
  (scope.kind === "packages" && scope.tooling === true);

/** The `test:tooling` script's concurrency, the one CI and `pnpm test` run. */
const toolingConcurrency = 2;
/** The concurrency the gate's tooling tests take when it may (D-454). */
const lockedToolingConcurrency = 4;
/** From this 1-minute load the host is busy: at most two workers (27 Nov). */
const busyLoad = 8;

/**
 * The tooling tests' concurrency for the gate (D-454): 4 when the gate holds
 * the host lock and the 1-minute load is under 8 as the step starts, so no
 * other gate competes for the host and the host has spare cores; 2 otherwise.
 * @param {Readonly<{ load: number; locked: boolean }>} host
 */
export const toolingTestConcurrency = ({ load, locked }) =>
  locked && load < busyLoad ? lockedToolingConcurrency : toolingConcurrency;

/**
 * The host this gate runs on: the rerun under the host lock sets
 * MAIA_GATE_LOCKED, and so does a caller that holds it.
 */
const hostToolingConcurrency = () =>
  toolingTestConcurrency({
    load: loadavg()[0] ?? Number.POSITIVE_INFINITY,
    locked: process.env.MAIA_GATE_LOCKED === "1",
  });

/**
 * `pnpm test:tooling` at its own concurrency. Another concurrency runs the
 * same script's words with that flag replaced: `pnpm test:tooling` would add
 * the flag after the file pattern, where node --test ignores it.
 * @param {string} root @param {number} concurrency
 * @returns {GateStep}
 */
export const toolingTestStep = (root, concurrency) => {
  const name = "tooling tests";
  if (concurrency === toolingConcurrency) {
    return { arguments: ["test:tooling"], command: "pnpm", name };
  }
  const manifest = /** @type {{ scripts: Record<string, string> }} */ (
    JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  );
  const script = manifest.scripts["test:tooling"] ?? "";
  const flag = `--test-concurrency=${String(toolingConcurrency)}`;
  if (!script.split(" ").includes(flag)) {
    throw new Error(`package.json test:tooling no longer passes ${flag}`);
  }
  return {
    arguments: [
      "exec",
      ...script
        .replaceAll('"', "")
        .split(" ")
        .map((word) =>
          word === flag ? `--test-concurrency=${String(concurrency)}` : word,
        ),
    ],
    command: "pnpm",
    name: `${name} (concurrency ${String(concurrency)})`,
  };
};

/**
 * The steps that run tests or build a package; the quick checks have none.
 * The tooling tests read their concurrency as they start (`atStart`).
 * @param {GateInput} input
 * @returns {ReadonlyArray<GateStep>}
 */
const testSteps = (input) => {
  const { root, scope, toolingTestConcurrency } = input;
  return [
    {
      ...toolingTestStep(root, toolingConcurrency),
      ...(toolingTestConcurrency === undefined
        ? {}
        : { atStart: () => toolingTestStep(root, toolingTestConcurrency()) }),
    },
    ...(scope.kind === "tooling"
      ? []
      : packageSteps(input, ciOnlySuites(root))),
  ];
};

/**
 * The quick checks' tests: those the change since `since` relates to, a
 * documentation change included (a test can read a README).
 * @param {GateInput} input @returns {GateStep}
 */
const relatedTestStep = ({ base, root, since }) => ({
  arguments: [
    join(root, "scripts/quality/gate-checks/related-tests.mjs"),
    "--base",
    base,
    ...(since === undefined ? [] : ["--since", since]),
  ],
  command: process.execPath,
  name: "related tests",
});

/**
 * The test steps: the related tests for the quick checks, else the tooling
 * tests and the package tasks for a change that selects them.
 * @param {GateInput} input @returns {ReadonlyArray<GateStep>}
 */
const plannedTests = (input) => {
  if (input.quick === true) return [relatedTestStep(input)];
  return input.scope.kind === "none" ? [] : testSteps(input);
};

/** @param {GateInput} input @returns {ReadonlyArray<GateStep>} */
export const planGate = (input) => {
  const { base, quick = false, root, scope } = input;
  return [
    ...policySteps(input),
    ...(scope.kind === "none" || !touchesTooling(scope)
      ? []
      : toolingSteps(input)),
    ...plannedTests(input),
    ...(quick || scope.kind === "none" ? [] : [exactMetricsStep(root, base)]),
    growthStep(root, base),
  ];
};

/**
 * Runs a step's command. A turbo run's stdout passes through a pipe, so the
 * gate reads the summary path turbo prints, and is then echoed.
 * @param {GateStep} step @param {string} root @param {NodeJS.ProcessEnv} environment
 */
const spawnStep = (step, root, environment) => {
  const turbo = step.turboRun === true;
  const result = spawnSync(step.command, step.arguments, {
    cwd: root,
    encoding: "utf8",
    env: environment,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["inherit", turbo ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (turbo) process.stdout.write(result.stdout);
  return result;
};

/** @param {GateStep} planned @param {string} root */
const runStep = (planned, root) => {
  const step = planned.atStart?.() ?? planned;
  const started = Date.now();
  const environment = { ...process.env, ...step.environment };
  const { status, stdout } = spawnStep(step, root, environment);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const verdict =
    step.turboRun === true
      ? turboRunVerdict({
          arguments_: step.arguments,
          command: step.command,
          environment,
          output: stdout,
          root,
          status,
        })
      : { passed: status === 0 };
  if (verdict.reason !== undefined) console.error(verdict.reason);
  const { passed } = verdict;
  console.info(`${passed ? "PASS" : "FAIL"} ${step.name} (${seconds}s)`);
  return passed;
};

/**
 * Without a usable base (no origin/main, a shallow clone) the gate checks
 * everything rather than blocking the push.
 * @param {string} root @param {string} base
 * @returns {Readonly<{ paths: ReadonlyArray<string>; scope: ChangeScope }>}
 */
const changesSince = (root, base) => {
  const changes = localChangedPaths(root, base);
  return "error" in changes
    ? {
        paths: [],
        scope: {
          kind: "all",
          reason: `${changes.error}; running everything (pass --base <ref> to narrow it)`,
        },
      }
    : { paths: changes.paths, scope: scopeForPaths(root, changes.paths) };
};

/**
 * Package tests get a throwaway MAIA_HOME and two Vitest workers, the CI
 * setting; VITEST_MAX_WORKERS raises them and MAIA_GATE_CONCURRENCY the
 * Turborepo tasks (turbo.json runs two).
 * @param {string} home
 */
const packageEnvironment = (home) => ({
  ...(process.env.MAIA_GATE_CONCURRENCY === undefined
    ? {}
    : { ["MAIA_GATE_CONCURRENCY"]: process.env.MAIA_GATE_CONCURRENCY }),
  ["MAIA_HOME"]: home,
  ["VITEST_MAX_WORKERS"]: process.env.VITEST_MAX_WORKERS ?? "2",
});

/**
 * Runs the steps in order and stops at the first that fails: 0 when all pass.
 * @param {ReadonlyArray<GateStep>} steps @param {string} root
 */
export const runSteps = (steps, root) => {
  const failed = steps.find((step) => !runStep(step, root));
  if (failed === undefined) return 0;
  console.error(
    `The gate failed at "${failed.name}". Fix it and rerun pnpm check:changed; pnpm check runs the full gate.`,
  );
  return 1;
};

/** @typedef {Readonly<{ base: string; quick?: boolean; root: string; since?: string }>} Change */

/**
 * The checks for what changed since `since`, or since the base without it;
 * the growth budget measures the whole change from the base either way. The
 * scope keeps every path changed since `since`, so a merge of the base still
 * runs repository-wide tooling and policy checks while file-specific format
 * and script lint narrow to `ownChangedPaths`.
 * @param {Change & Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; toolingTestConcurrency?: () => number }>} input
 */
export const planChange = ({
  base,
  environment,
  quick,
  root,
  since,
  toolingTestConcurrency: concurrency,
}) => {
  const from = since ?? base;
  const { paths, scope } = changesSince(root, from);
  const steps = planGate({
    base,
    changedPaths: paths,
    environment,
    ...(since === undefined
      ? {}
      : { ownPaths: ownChangedPaths(root, base, paths) }),
    ...(quick === undefined ? {} : { quick }),
    root,
    scope,
    ...(since === undefined ? {} : { since }),
    ...(concurrency === undefined
      ? {}
      : { toolingTestConcurrency: concurrency }),
  });
  return { from, scope, steps };
};

/** @param {ReadonlyArray<GateStep>} steps @returns {"all" | ReadonlyArray<string>} */
const formatTargets = (steps) => {
  if (steps.some((step) => step.name === "format")) return "all";
  const partial = steps.find((step) => step.name.startsWith("format ("));
  return partial === undefined ? [] : partial.arguments.slice(3).toSorted();
};

/** @param {ReadonlyArray<GateStep>} steps @returns {import("./gate-stamp.mjs").LintCoverage} */
const lintTargets = (steps) => {
  const all = steps.find((step) => step.name === "tooling lint");
  if (all !== undefined) {
    return all.arguments.includes("--cache") ? "all" : "all-uncached";
  }
  const partial = steps.find((step) => step.name.startsWith("tooling lint ("));
  if (partial === undefined) return [];
  const end = partial.arguments.indexOf("--no-warn-ignored");
  return (end === -1 ? [] : partial.arguments.slice(0, end)).toSorted();
};

/** @param {Readonly<{ base: string; root: string; scope: ChangeScope; since?: string; steps: ReadonlyArray<GateStep> }>} plan @returns {ReadonlyArray<string> | undefined} */
const testTargets = ({ base, root, scope, since, steps }) => {
  if (steps.some((step) => step.name === "related tests")) {
    return plannedRelatedTestFiles({
      base,
      root,
      ...(since === undefined ? {} : { since }),
    });
  }
  const hasTooling = steps.some((step) =>
    step.name.startsWith("tooling tests"),
  );
  const hasPackages = steps.some((step) => step.name.startsWith("packages:"));
  if (hasTooling && hasPackages && scope.kind === "all") return ["*"];
  const directories =
    hasPackages && scope.kind === "packages"
      ? listWorkspacePackages(root, [])
          .filter(({ name }) => scope.names.includes(name))
          .map(({ path }) => `pkg:${path}`)
      : [];
  return [...(hasTooling ? ["tooling:*"] : []), ...directories].toSorted();
};

/**
 * Exact check coverage for a planned gate run, or undefined when test targets
 * cannot resolve cleanly (fail closed).
 * @param {Readonly<{ base: string; root: string; scope: ChangeScope; since?: string; steps: ReadonlyArray<GateStep> }>} plan
 * @returns {import("./gate-stamp.mjs").StampCoverage | undefined}
 */
export const stepCoverage = (plan) => {
  const tests = testTargets(plan);
  if (tests === undefined) return;
  return {
    format: formatTargets(plan.steps),
    lint: lintTargets(plan.steps),
    tests,
    typecheck: plan.steps.some((step) => step.name === "tooling typecheck"),
    v: 1,
  };
};

/**
 * Exact quick-check coverage required for pushing HEAD against `base` (and
 * optional `since`), or undefined if planning fails (fail closed).
 * @param {Readonly<{ base: string; root: string; since?: string }>} input
 * @returns {import("./gate-stamp.mjs").StampCoverage | undefined}
 */
export const requiredQuickCoverage = ({ base, root, since }) => {
  try {
    const { scope, steps } = planChange({
      base,
      environment: {},
      quick: true,
      root,
      ...(since === undefined ? {} : { since }),
    });
    return stepCoverage({
      base,
      root,
      scope,
      ...(since === undefined ? {} : { since }),
      steps,
    });
  } catch {
    return;
  }
};

/**
 * The steps and check coverage for a change, measured since `pinned` when the
 * stamp pinned a base.
 * @param {Change} change @param {string} home @param {string} [pinned]
 */
const planSteps = (change, home, pinned) => {
  const since = pinned ?? change.since;
  const { scope, steps } = planChange({
    ...change,
    environment: packageEnvironment(home),
    ...(since === undefined ? {} : { since }),
    toolingTestConcurrency: hostToolingConcurrency,
  });
  console.info(
    `${change.quick === true ? "Quick checks" : "Gate"} against ${change.since ?? change.base}: ${describeScope(scope)}`,
  );
  const coverage = stepCoverage({
    base: change.base,
    root: change.root,
    scope,
    ...(since === undefined ? {} : { since }),
    steps,
  });
  return { coverage, steps };
};

/** @param {import("./gate-stamp.mjs").Stamp} stamp */
const stampedLine = (stamp) =>
  `Stamped tree ${stamp.tree.slice(0, 8)}: a push of it skips the hook's quick checks for 24 hours.${
    stamp.seconds === undefined
      ? ""
      : ` The gate took ${stamp.seconds} s, which the push names as this change set's Loop-Time.`
  }`;

/**
 * The quick checks plan against the base as a push does, so their plan stays
 * the one a push without a stamp runs; the gate plans from the pinned commit.
 * `execute` runs the planned steps and returns the exit code.
 * @param {Change & Readonly<{ dryRun: boolean; execute?: (steps: ReadonlyArray<GateStep>, root: string) => number }>} input
 */
export const runGate = ({ dryRun, execute = runSteps, ...change }) => {
  const { path: home, remove } = makeTemporaryDirectory(
    join(tmpdir(), "maia-check-home-"),
  );
  try {
    if (dryRun) {
      planSteps(change, home).steps.forEach((step) => {
        console.info(`- ${step.name}`);
      });
      return 0;
    }
    const { code, stamp } = runStamped({
      from: change.since ?? change.base,
      root: change.root,
      run: (base) => {
        const pinned = change.quick === true ? undefined : base;
        const { coverage, steps } = planSteps(change, home, pinned);
        const exitCode = execute(steps, change.root);
        return coverage === undefined ? exitCode : { code: exitCode, coverage };
      },
      // The fast gate's time is the change set's local loop time (DX-3.1).
      timed: change.quick !== true,
    });
    if (stamp !== undefined) console.info(stampedLine(stamp));
    return code;
  } finally {
    remove();
  }
};

const lockWaitSeconds = 15 * 60;
/** flock(1) exits with this when the wait ran out; the gate exits 0 or 1. */
const lockBusyStatus = 75;

/**
 * One gate at a time on a shared host: the gate runs again under flock(1) on
 * a lock in the temporary directory, and waits at most 15 minutes for it, so
 * gates never pile up for hours behind a holder. The result carries an error
 * where flock is missing, and the gate then runs here.
 */
const rerunUnderHostLock = () =>
  spawnSync(
    "flock",
    [
      "--timeout",
      String(lockWaitSeconds),
      "--conflict-exit-code",
      String(lockBusyStatus),
      join(tmpdir(), "maia-gate.lock"),
      process.execPath,
      ...process.argv.slice(1),
    ],
    { env: { ...process.env, ["MAIA_GATE_LOCKED"]: "1" }, stdio: "inherit" },
  );

/** @param {number | null} status */
const lockedExitCode = (status) => {
  if (status !== lockBusyStatus) return status ?? 1;
  console.error(
    `Another gate held the host lock for ${String(lockWaitSeconds / 60)} minutes, so this one did not start. Run it again later. A push does not need it: the pre-push hook runs pnpm check:changed --quick, and CI runs every check.`,
  );
  return 1;
};

/**
 * Whether a run builds or tests, and so takes the host lock and reads the
 * memory floor. A dry run and the quick checks do neither: they are light,
 * and a push must never wait for another gate.
 * @param {GateOptions} options
 */
export const isHeavyRun = (options) =>
  !options.dryRun && options.quick !== true;

/**
 * Runs the gate in this process. A heavy run checks the memory floor first,
 * with the lock held: a gate that waited for another one reads the memory
 * that gate freed.
 * @param {GateOptions} options
 */
const runHere = (options) => {
  const quick = options.quick === true;
  if (isHeavyRun(options)) assertMemoryFloor({ environment: process.env });
  return runGate({
    base: options.base ?? defaultBase(repositoryRoot),
    dryRun: options.dryRun,
    ...(quick ? { quick } : {}),
    root: repositoryRoot,
    ...(options.since === undefined ? {} : { since: options.since }),
  });
};

/**
 * The command line: a heavy run takes the host lock unless its caller holds
 * it (MAIA_GATE_LOCKED=1, which the rerun under the lock sets too). Before
 * that wait, and so once per invocation, a run that plans a build refuses an
 * install the Node build would refuse.
 * @param {Readonly<{
 *   arguments_: ReadonlyArray<string>;
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   rerun?: () => Readonly<{ error?: Error; status: number | null }>;
 *   root: string;
 *   run?: (options: GateOptions) => number;
 *   scopeOf?: (root: string, from: string) => ChangeScope;
 * }>} input
 * @returns {number} the exit code
 */
export const runCommandLine = ({
  arguments_,
  environment,
  rerun = rerunUnderHostLock,
  root,
  run = runHere,
  scopeOf = (at, from) => changesSince(at, from).scope,
}) => {
  const options = parseGateArguments(arguments_);
  if (!isHeavyRun(options) || environment.MAIA_GATE_LOCKED === "1") {
    return run(options);
  }
  const from = options.since ?? options.base ?? defaultBase(root);
  if (scopeOf(root, from).kind !== "none") {
    assertPrivateInstall(root);
  }
  const locked = rerun();
  return locked.error === undefined
    ? lockedExitCode(locked.status)
    : run(options);
};

if (isDirectRun(import.meta.url)) {
  try {
    process.exitCode = runCommandLine({
      arguments_: process.argv.slice(2),
      environment: process.env,
      root: repositoryRoot,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
