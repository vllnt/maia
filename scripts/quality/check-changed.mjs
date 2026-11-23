import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  describeScope,
  filteredTurboArguments,
  localChangedPaths,
  runGit,
  scopeForPaths,
  selectPackages,
} from "./change-scope.mjs";
import { assertMemoryFloor } from "./gate-memory.mjs";
import { runStamped } from "./gate-stamp.mjs";

/**
 * The fast local gate runs the checks that a change since the base can
 * affect; the pre-push hook runs it. Every change runs the format, policy
 * and growth checks. Package changes add the tooling tests and Turborepo
 * lint, typecheck, build and test for the affected packages and their
 * dependents. A change to scripts that no package task reaches runs the
 * tooling lint, typecheck and tests, and no package task; a script a package
 * reaches adds the packages that reach it. Root changes run every check.
 * Package tests get a throwaway MAIA_HOME. `pnpm check` stays the full gate,
 * and a push to main tests every package after a change to the tooling
 * alone. A pass on a clean tree leaves a stamp (gate-stamp.mjs) that lets a
 * push of that tree skip the gate. The gate refuses a host with too little
 * available memory before its first check (gate-memory.mjs).
 */

/** @typedef {import("./change-scope.mjs").ChangeScope} ChangeScope */

/**
 * @typedef {Readonly<{
 *   arguments: ReadonlyArray<string>;
 *   command: string;
 *   environment?: Readonly<NodeJS.ProcessEnv>;
 *   name: string;
 * }>} GateStep
 */

const prettierPattern =
  /\.(?:cjs|cts|js|json|jsonc|md|mdx|mjs|mts|ts|tsx|txt|ya?ml)$/u;
const maximumFormatPaths = 400;
const usage =
  "Usage: pnpm check:changed [--base <ref>] [--since <ref>] [--dry-run]";

/** @param {string} root @param {string} name */
const binary = (root, name) => join(root, "node_modules", ".bin", name);

/** Files the fast gate and the pre-commit hook check with Prettier. @param {string} path */
export const isFormatCheckedPath = (path) =>
  path !== "pnpm-lock.yaml" && prettierPattern.test(path);

/** @typedef {Readonly<{ base?: string; dryRun: boolean; since?: string }>} GateOptions */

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
 * Prettier over the changed files. A root change (the Prettier version or
 * ignore file, for example) or a path count above the limit checks the whole
 * repository instead.
 * @param {string} root @param {ReadonlyArray<string>} changedPaths @param {ChangeScope} scope
 * @returns {GateStep}
 */
const formatStep = (root, changedPaths, scope) => {
  const paths = changedPaths.filter(
    (path) => isFormatCheckedPath(path) && existsSync(join(root, path)),
  );
  return scope.kind === "all" || paths.length > maximumFormatPaths
    ? { arguments: ["format:check"], command: "pnpm", name: "format" }
    : {
        arguments: [
          "--check",
          "--ignore-unknown",
          "--no-error-on-unmatched-pattern",
          ...paths,
        ],
        command: binary(root, "prettier"),
        name: `format (${String(paths.length)} changed file(s))`,
      };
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

/** @param {string} root @returns {ReadonlyArray<GateStep>} */
const toolingSteps = (root) => [
  {
    arguments: ["scripts", "--max-warnings", "0", ...eslintCache],
    command: binary(root, "eslint"),
    name: "tooling lint",
  },
  {
    arguments: [
      "--project",
      "scripts/tsconfig.json",
      "--noEmit",
      "--incremental",
      "--tsBuildInfoFile",
      "node_modules/.cache/tsc/tooling.tsbuildinfo",
    ],
    command: binary(root, "tsc"),
    name: "tooling typecheck",
  },
];

/** A check that is one Node script under scripts/quality. @param {string} root @param {string} script @param {string} name @returns {GateStep} */
const qualityScript = (root, script, name) => ({
  arguments: [join(root, "scripts/quality", script)],
  command: process.execPath,
  name,
});

/**
 * @param {string} root @param {ReadonlyArray<string>} changedPaths @param {ChangeScope} scope
 * @returns {ReadonlyArray<GateStep>}
 */
const policySteps = (root, changedPaths, scope) => [
  formatStep(root, changedPaths, scope),
  qualityScript(root, "lint-policy.mjs", "lint policy"),
  qualityScript(root, "documentation-policy.mjs", "documentation policy"),
  qualityScript(root, "documentation-contract.mjs", "documentation contract"),
  qualityScript(root, "registry-parity.mjs", "registry parity"),
  qualityScript(root, "cli-grammar.mjs", "cli grammar"),
  qualityScript(root, "environment-variables.mjs", "environment variables"),
  qualityScript(root, "add-harness.mjs", "add harness"),
];

/** Last, so a budget overrun never hides a failing check. @param {string} root @param {string} base @returns {GateStep} */
const growthStep = (root, base) => ({
  arguments: [join(root, "scripts/quality/growth.mjs"), "--base", base],
  command: process.execPath,
  name: "growth budget",
});

/**
 * @param {string} root @param {ChangeScope} scope @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {GateStep}
 */
const packageStep = (root, scope, environment) => ({
  arguments: filteredTurboArguments(
    [
      "run",
      "lint",
      "typecheck",
      "build",
      "test",
      ...(environment.MAIA_GATE_CONCURRENCY === undefined
        ? []
        : [`--concurrency=${environment.MAIA_GATE_CONCURRENCY}`]),
      "--output-logs=errors-only",
    ],
    selectPackages(scope, { allNames: [], exclude: [], include: [] }),
  ),
  command: binary(root, "turbo"),
  environment,
  name: "packages: lint, typecheck, build, test",
});

/** Whether the change touches the scripts, so their lint and typecheck run. @param {ChangeScope} scope */
const touchesTooling = (scope) =>
  scope.kind === "all" ||
  scope.kind === "tooling" ||
  (scope.kind === "packages" && scope.tooling === true);

/**
 * @param {Readonly<{ base: string; changedPaths: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string; scope: ChangeScope }>} input
 * @returns {ReadonlyArray<GateStep>}
 */
export const planGate = ({ base, changedPaths, environment, root, scope }) => [
  ...policySteps(root, changedPaths, scope),
  ...(scope.kind === "none"
    ? []
    : [
        ...(touchesTooling(scope) ? toolingSteps(root) : []),
        { arguments: ["test:tooling"], command: "pnpm", name: "tooling tests" },
        ...(scope.kind === "tooling"
          ? []
          : [packageStep(root, scope, environment)]),
      ]),
  growthStep(root, base),
];

/** @param {GateStep} step @param {string} root */
const runStep = (step, root) => {
  const started = Date.now();
  const result = spawnSync(step.command, step.arguments, {
    cwd: root,
    env: { ...process.env, ...step.environment },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const passed = result.status === 0;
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

/** @param {ReadonlyArray<GateStep>} steps @param {string} root */
const runSteps = (steps, root) => {
  const failed = steps.find((step) => !runStep(step, root));
  if (failed === undefined) return 0;
  console.error(
    `The fast gate failed at "${failed.name}". Fix it and rerun pnpm check:changed; pnpm check runs the full gate.`,
  );
  return 1;
};

/** @typedef {Readonly<{ base: string; root: string; since?: string }>} Change */

/**
 * The checks for what changed since `since`, or since the base without it;
 * the growth budget measures the whole change from the base either way.
 * @param {Change & Readonly<{ environment: Readonly<NodeJS.ProcessEnv> }>} input
 */
export const planChange = ({ base, environment, root, since }) => {
  const from = since ?? base;
  const { paths, scope } = changesSince(root, from);
  const steps = planGate({
    base,
    changedPaths: paths,
    environment,
    root,
    scope,
  });
  return { from, scope, steps };
};

/**
 * The steps for a change, measured since `pinned` when the stamp pinned a base.
 * @param {Change} change @param {string} home @param {string} [pinned]
 */
const planSteps = (change, home, pinned) => {
  const since = pinned ?? change.since;
  const { scope, steps } = planChange({
    ...change,
    environment: packageEnvironment(home),
    ...(since === undefined ? {} : { since }),
  });
  console.info(
    `Fast gate against ${change.since ?? change.base}: ${describeScope(scope)}`,
  );
  return steps;
};

/** @param {Change & Readonly<{ dryRun: boolean }>} input */
export const runGate = ({ dryRun, ...change }) => {
  const home = mkdtempSync(join(tmpdir(), "maia-check-home-"));
  try {
    if (dryRun) {
      planSteps(change, home).forEach((step) => {
        console.info(`- ${step.name}`);
      });
      return 0;
    }
    const { code, stamp } = runStamped({
      from: change.since ?? change.base,
      root: change.root,
      run: (base) => runSteps(planSteps(change, home, base), change.root),
    });
    if (stamp !== undefined) {
      console.info(
        `Stamped tree ${stamp.tree.slice(0, 8)}: a push of it skips this gate for 24 hours.`,
      );
    }
    return code;
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

/**
 * One gate at a time on a shared host: the gate runs again under flock(1) on
 * a lock in the temporary directory. The result carries an error where flock
 * is missing, and the gate then runs here.
 */
const rerunUnderHostLock = () =>
  spawnSync(
    "flock",
    [
      join(tmpdir(), "maia-gate.lock"),
      process.execPath,
      ...process.argv.slice(1),
    ],
    { env: { ...process.env, ["MAIA_GATE_LOCKED"]: "1" }, stdio: "inherit" },
  );

/**
 * Runs the gate in this process. A real run checks the memory floor first,
 * with the lock held: a gate that waited for another one reads the memory
 * that gate freed.
 * @param {GateOptions} options
 */
const runHere = (options) => {
  if (!options.dryRun) assertMemoryFloor({ environment: process.env });
  return runGate({
    base: options.base ?? defaultBase(repositoryRoot),
    dryRun: options.dryRun,
    root: repositoryRoot,
    ...(options.since === undefined ? {} : { since: options.since }),
  });
};

if (isDirectRun(import.meta.url)) {
  try {
    const options = parseGateArguments(process.argv.slice(2));
    // MAIA_GATE_LOCKED=1: the caller already holds the lock.
    const locked =
      options.dryRun || process.env.MAIA_GATE_LOCKED === "1"
        ? undefined
        : rerunUnderHostLock();
    process.exitCode =
      locked !== undefined && locked.error === undefined
        ? (locked.status ?? 1)
        : runHere(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
