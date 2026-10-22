import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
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

/**
 * The fast local gate runs the checks that a change since the base can
 * affect; the pre-push hook runs it. Every change runs the format, policy
 * and growth checks. Package changes
 * add the tooling tests and Turborepo lint, typecheck, build and test for the
 * affected packages and their dependents. Root or tooling changes run every
 * check. Package tests get a throwaway MAIA_HOME. `pnpm check` stays the full
 * gate, and CI on main runs everything.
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
  /\.(?:cjs|cts|js|json|jsonc|md|mjs|mts|ts|tsx|txt|ya?ml)$/u;
const maximumFormatPaths = 400;
const usage = "Usage: pnpm check:changed [--base <ref>] [--dry-run]";

/** @param {string} root @param {string} name */
const binary = (root, name) => join(root, "node_modules", ".bin", name);

/** Files the fast gate and the pre-commit hook check with Prettier. @param {string} path */
export const isFormatCheckedPath = (path) =>
  path !== "pnpm-lock.yaml" && prettierPattern.test(path);

/**
 * @param {ReadonlyArray<string>} arguments_
 * @returns {Readonly<{ base?: string; dryRun: boolean }>}
 */
export const parseGateArguments = (arguments_) => {
  const dryRun = arguments_.includes("--dry-run");
  const rest = arguments_.filter((argument) => argument !== "--dry-run");
  const [option, value, ...extra] = rest;
  if (option === undefined) return { dryRun };
  if (option === "--base" && value !== undefined && extra.length === 0) {
    return { base: value, dryRun };
  }
  throw new Error(`Unknown arguments: ${rest.join(" ")}\n${usage}`);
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

/** @param {string} root @returns {ReadonlyArray<GateStep>} */
const toolingSteps = (root) => [
  {
    arguments: ["scripts", "--max-warnings", "0"],
    command: binary(root, "eslint"),
    name: "tooling lint",
  },
  {
    arguments: ["--project", "scripts/tsconfig.json", "--noEmit"],
    command: binary(root, "tsc"),
    name: "tooling typecheck",
  },
];

/**
 * @param {string} root @param {ReadonlyArray<string>} changedPaths @param {ChangeScope} scope
 * @returns {ReadonlyArray<GateStep>}
 */
const policySteps = (root, changedPaths, scope) => [
  formatStep(root, changedPaths, scope),
  {
    arguments: [join(root, "scripts/quality/lint-policy.mjs")],
    command: process.execPath,
    name: "lint policy",
  },
  {
    arguments: [join(root, "scripts/quality/documentation-policy.mjs")],
    command: process.execPath,
    name: "documentation policy",
  },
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
      "--concurrency=8",
      "--output-logs=errors-only",
    ],
    selectPackages(scope, { allNames: [], exclude: [], include: [] }),
  ),
  command: binary(root, "turbo"),
  environment,
  name: "packages: lint, typecheck, build, test",
});

/**
 * @param {Readonly<{ base: string; changedPaths: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string; scope: ChangeScope }>} input
 * @returns {ReadonlyArray<GateStep>}
 */
export const planGate = ({ base, changedPaths, environment, root, scope }) => [
  ...policySteps(root, changedPaths, scope),
  ...(scope.kind === "none"
    ? []
    : [
        ...(scope.kind === "all" ? toolingSteps(root) : []),
        { arguments: ["test:tooling"], command: "pnpm", name: "tooling tests" },
        packageStep(root, scope, environment),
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
 * Package tests get a throwaway MAIA_HOME and, on larger machines, more
 * Vitest workers than the CI default of two.
 * @param {string} home
 */
const packageEnvironment = (home) => ({
  ["MAIA_HOME"]: home,
  ["VITEST_MAX_WORKERS"]:
    process.env.VITEST_MAX_WORKERS ??
    String(Math.max(2, Math.floor(availableParallelism() / 3))),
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

/** @param {Readonly<{ base: string; dryRun: boolean; root: string }>} input */
export const runGate = ({ base, dryRun, root }) => {
  const { paths, scope } = changesSince(root, base);
  console.info(`Fast gate against ${base}: ${describeScope(scope)}`);
  const home = mkdtempSync(join(tmpdir(), "maia-check-home-"));
  try {
    const steps = planGate({
      base,
      changedPaths: paths,
      environment: packageEnvironment(home),
      root,
      scope,
    });
    if (!dryRun) return runSteps(steps, root);
    steps.forEach((step) => {
      console.info(`- ${step.name}`);
    });
    return 0;
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

if (isDirectRun(import.meta.url)) {
  try {
    const options = parseGateArguments(process.argv.slice(2));
    process.exitCode = runGate({
      base: options.base ?? defaultBase(repositoryRoot),
      dryRun: options.dryRun,
      root: repositoryRoot,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
