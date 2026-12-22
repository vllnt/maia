import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";

import { throwIfInterrupted } from "./interrupt.mjs";
import { measured, unavailable } from "./measurement.mjs";

/**
 * Line and branch coverage per package (R0b TQ0). The collector runs each
 * package's own `test` script with coverage turned on, so the packages and
 * their published manifests carry no second copy of it, and reads the
 * `coverage/lcov.info` it writes: Node's built-in coverage for the
 * `node:test` suites, `@vitest/coverage-v8` for protocol and the Node. The
 * files the tests load count; the exclusions drop tests, `testing/` support
 * and code outside the package. A suite that fails reports its package as
 * unavailable rather than a lower number.
 */

/** @typedef {import("../../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */
/** @typedef {Readonly<{ home: string; root: string; workspaces: ReadonlyArray<WorkspacePackage> }>} CoverageContext */

const suiteTimeout = 30 * 60_000;
/** The repository's `node:test` command, from a package at any depth. */
const nodeTestRunner =
  /node --import (?:\.\.\/)+scripts\/lib\/test-environment\.mjs --test/u;
const freshReportDirectory =
  "node -e \"const fs=require('node:fs');fs.rmSync('coverage',{force:true,recursive:true});fs.mkdirSync('coverage')\"";
const nodeTestCoverage = [
  "--experimental-test-coverage",
  '--test-coverage-exclude="../**"',
  '--test-coverage-exclude="../../**"',
  '--test-coverage-exclude="**/node_modules/**"',
  '--test-coverage-exclude="**/*.test.*"',
  '--test-coverage-exclude="**/testing/**"',
  "--test-reporter=spec",
  "--test-reporter-destination=stdout",
  "--test-reporter=lcov",
  "--test-reporter-destination=coverage/lcov.info",
].join(" ");
const vitestCoverage = [
  "--coverage.enabled",
  "--coverage.provider=v8",
  "--coverage.reporter=lcovonly",
  "--coverage.reporter=text-summary",
  "--coverage.reportsDirectory=coverage",
  '--coverage.exclude="**/testing/**"',
].join(" ");

/**
 * A package's test command, following one `pnpm <script>` indirection.
 * @param {Readonly<Record<string, string>>} scripts
 */
const testCommand = (scripts) => {
  const test = scripts.test ?? "";
  const alias = /^pnpm (?:run )?([\w:-]+)$/u.exec(test)?.[1];
  return alias === undefined ? test : (scripts[alias] ?? "");
};

/**
 * The test command with coverage turned on, or none for a runner this
 * collector does not know.
 * @param {string} command @returns {string | undefined}
 */
export const coverageCommand = (command) => {
  const runner = nodeTestRunner.exec(command)?.[0];
  if (runner !== undefined)
    return `${freshReportDirectory} && ${command.replace(runner, () => `${runner} ${nodeTestCoverage}`)}`;
  return /^vitest run\b/u.test(command)
    ? `${command} ${vitestCoverage}`
    : undefined;
};

/**
 * @typedef {Readonly<{ branchesFound: number; branchesHit: number; linesFound: number; linesHit: number }>} CoverageTotals
 */

/** @type {Readonly<Record<string, keyof CoverageTotals>>} */
const totalKeys = {
  ["BRF"]: "branchesFound",
  ["BRH"]: "branchesHit",
  ["LF"]: "linesFound",
  ["LH"]: "linesHit",
};

/**
 * Sums the per-file totals of an lcov report.
 * @param {string} text @returns {CoverageTotals}
 */
export const lcovTotals = (text) =>
  text.split("\n").reduce(
    (totals, line) => {
      const separator = line.indexOf(":");
      const key = totalKeys[line.slice(0, separator)];
      const value = Number(line.slice(separator + 1));
      return key === undefined || !Number.isSafeInteger(value)
        ? totals
        : { ...totals, [key]: totals[key] + value };
    },
    { branchesFound: 0, branchesHit: 0, linesFound: 0, linesHit: 0 },
  );

/** A percentage with two decimals; none for an empty denominator. @param {number} hit @param {number} found */
const percent = (hit, found) =>
  found === 0 ? undefined : Math.round((hit / found) * 10_000) / 100;

/**
 * The two coverage measurements of one report.
 * @param {CoverageTotals} totals @param {string} subject
 * @returns {ReadonlyArray<Measurement>}
 */
export const coverageOf = (totals, subject) =>
  /** @type {const} */ ([
    ["coverage.lines", percent(totals.linesHit, totals.linesFound)],
    ["coverage.branches", percent(totals.branchesHit, totals.branchesFound)],
  ]).map(([metric, value]) =>
    value === undefined
      ? unavailable(metric, "the report has no lines or branches", subject)
      : measured(metric, value, subject),
  );

/** @param {string} reason @param {string} subject */
const bothUnavailable = (reason, subject) =>
  ["coverage.lines", "coverage.branches"].map((metric) =>
    unavailable(metric, reason, subject),
  );

/** @param {string} root @param {WorkspacePackage} workspace @returns {Readonly<Record<string, string>>} */
const scriptsOf = (root, { path }) => {
  /** @type {unknown} */
  const manifest = JSON.parse(
    readFileSync(join(root, path, "package.json"), "utf8"),
  );
  const scripts =
    typeof manifest === "object" && manifest !== null && "scripts" in manifest
      ? manifest.scripts
      : undefined;
  return typeof scripts === "object" && scripts !== null
    ? /** @type {Readonly<Record<string, string>>} */ (scripts)
    : {};
};

/**
 * Runs one package's suite with coverage, as `pnpm run` would (the package's
 * `node_modules/.bin` first on PATH), and reads the report it wrote.
 * @param {CoverageContext} context @param {WorkspacePackage} workspace @param {string} command
 * @returns {ReadonlyArray<Measurement>}
 */
const packageCoverage = (context, workspace, command) => {
  const directory = join(context.root, workspace.path);
  const startedAt = Date.now();
  const result = spawnSync(command, {
    cwd: directory,
    env: {
      ...process.env,
      ["MAIA_HOME"]: context.home,
      // A suite started from inside node:test must run on its own, not
      // report to the outer runner.
      ["NODE_TEST_CONTEXT"]: undefined,
      ["PATH"]: [join(directory, "node_modules/.bin"), process.env.PATH].join(
        delimiter,
      ),
    },
    shell: true,
    stdio: "ignore",
    timeout: suiteTimeout,
  });
  throwIfInterrupted(result);
  const report = join(directory, "coverage/lcov.info");
  if (result.status !== 0)
    return bothUnavailable(
      `the test suite with coverage exited ${String(result.status ?? result.signal)}`,
      workspace.name,
    );
  return existsSync(report) && statSync(report).mtimeMs >= startedAt
    ? coverageOf(lcovTotals(readFileSync(report, "utf8")), workspace.name)
    : bothUnavailable("the suite wrote no coverage/lcov.info", workspace.name);
};

/**
 * Coverage of every package with a test suite, one suite at a time. It takes
 * minutes: run it on request (`pnpm coverage` builds first), never on every
 * push.
 * @param {CoverageContext} context @returns {ReadonlyArray<Measurement>}
 */
export const coverageMeasurements = (context) =>
  context.workspaces.flatMap((workspace) => {
    const scripts = scriptsOf(context.root, workspace);
    if (scripts.test === undefined) return [];
    const command = coverageCommand(testCommand(scripts));
    return command === undefined
      ? bothUnavailable(
          "its test script uses a runner without a coverage form",
          workspace.name,
        )
      : packageCoverage(context, workspace, command);
  });
