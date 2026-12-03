import console from "node:console";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

/**
 * React Doctor on the web app, offline, against a baseline that never grows.
 * The web app's `lint` script runs it last, so Turborepo, the change scope,
 * `pnpm check:changed` and the CI lint job run it whenever the web app, this
 * script or the baseline changes. `--no-score` skips the score API, the share
 * URL and crash reports, and `--no-supply-chain` the dependency lookups: the
 * scan reads the files alone. The baseline counts the findings of each file
 * and rule that predate the check. More than it allows fails; fewer fails
 * too, until a commit lowers the count, so the baseline never hides a fix.
 * Exit 0: passed. Exit 1: a finding or a stale count. Exit 2: the scan did
 * not run.
 */

export const baselinePath = "scripts/quality/react-doctor-baseline.json";
const webDirectory = "apps/web";

/** @typedef {Readonly<{ filePath: string; line: number; rule: string; title: string }>} Diagnostic */

/**
 * The arguments of one offline scan that writes its JSON report to `report`.
 * @param {string} report
 */
export const doctorArguments = (report) => [
  ".",
  "--no-score",
  "--no-supply-chain",
  "--yes",
  "--no-color",
  "--blocking",
  "none",
  "--json",
  "--json-out",
  report,
];

/** @param {Diagnostic} diagnostic */
const findingKey = ({ filePath, rule }) => `${filePath}: ${rule}`;

/**
 * The findings of each file and rule.
 * @param {ReadonlyArray<Diagnostic>} diagnostics
 * @returns {ReadonlyMap<string, number>}
 */
export const countFindings = (diagnostics) => {
  /** @type {Map<string, number>} */
  const counts = new Map();
  diagnostics.forEach((diagnostic) => {
    const key = findingKey(diagnostic);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return counts;
};

/**
 * Each file and rule over its count, with each of its findings.
 * @param {ReadonlyArray<Diagnostic>} diagnostics
 * @param {ReadonlyMap<string, number>} counts
 * @param {Readonly<Record<string, number>>} baseline
 */
const overProblems = (diagnostics, counts, baseline) =>
  [...counts]
    .filter(([key, count]) => count > (baseline[key] ?? 0))
    .flatMap(([key, count]) => [
      `${key}: ${String(count)} finding(s), the baseline allows ${String(baseline[key] ?? 0)}`,
      ...diagnostics
        .filter((diagnostic) => findingKey(diagnostic) === key)
        .map(
          ({ filePath, line, title }) =>
            `  ${webDirectory}/${filePath}:${String(line)} ${title}`,
        ),
    ]);

/**
 * Each count the scan no longer reaches.
 * @param {ReadonlyMap<string, number>} counts
 * @param {Readonly<Record<string, number>>} baseline
 */
const staleProblems = (counts, baseline) =>
  Object.entries(baseline)
    .filter(([key, allowed]) => (counts.get(key) ?? 0) < allowed)
    .map(([key, allowed]) => {
      const count = counts.get(key) ?? 0;
      return count === 0
        ? `${baselinePath}: remove "${key}", which no longer occurs`
        : `${baselinePath}: lower "${key}" from ${String(allowed)} to ${String(count)}`;
    });

/**
 * What fails: a file and rule over its count, and a count the scan no longer
 * reaches.
 * @param {ReadonlyArray<Diagnostic>} diagnostics
 * @param {Readonly<Record<string, number>>} baseline
 * @returns {Readonly<{ fix?: string; problems: ReadonlyArray<string> }>}
 */
export const compareWithBaseline = (diagnostics, baseline) => {
  const counts = countFindings(diagnostics);
  const problems = [
    ...overProblems(diagnostics, counts, baseline),
    ...staleProblems(counts, baseline),
  ];
  return problems.length === 0
    ? { problems }
    : {
        fix: "fix each new finding (`pnpm --dir apps/web exec react-doctor why <file>:<line>` explains one); lower or remove a baseline count the change resolved; never raise one",
        problems,
      };
};

/** @param {string} root @returns {Readonly<Record<string, number>>} */
export const readBaseline = (root) => {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(resolve(root, baselinePath), "utf8"));
  const findings =
    typeof parsed === "object" && parsed !== null && "findings" in parsed
      ? parsed.findings
      : undefined;
  if (
    typeof findings !== "object" ||
    findings === null ||
    Array.isArray(findings) ||
    !Object.values(findings).every(
      (count) => Number.isInteger(count) && count > 0,
    )
  ) {
    throw new Error(
      `${baselinePath} must hold a findings object of positive counts`,
    );
  }
  return /** @type {Record<string, number>} */ (findings);
};

/**
 * The findings of a finished scan's report, or undefined when it holds none.
 * @param {string} report
 * @returns {ReadonlyArray<Diagnostic> | undefined}
 */
const readReport = (report) => {
  try {
    /** @type {{ diagnostics?: unknown; ok?: unknown }} */
    const parsed = JSON.parse(readFileSync(report, "utf8"));
    return parsed.ok === true && Array.isArray(parsed.diagnostics)
      ? /** @type {ReadonlyArray<Diagnostic>} */ (parsed.diagnostics)
      : undefined;
  } catch {
    return;
  }
};

/**
 * Runs the scan and reads its report.
 * @param {string} root
 * @returns {ReadonlyArray<Diagnostic>}
 */
const scan = (root) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-react-doctor-"));
  try {
    const report = join(directory, "report.json");
    const result = runCommand({
      arguments: [
        resolve(
          root,
          webDirectory,
          "node_modules/react-doctor/bin/react-doctor.js",
        ),
        ...doctorArguments(report),
      ],
      command: process.execPath,
      cwd: resolve(root, webDirectory),
      environment: { ["DO_NOT_TRACK"]: "1" },
    });
    const diagnostics = result.status === 0 ? readReport(report) : undefined;
    if (diagnostics === undefined) {
      throw new Error(
        `react-doctor did not finish (exit ${String(result.status)}): ${(result.stderr || result.stdout).trim().slice(0, 2000)}`,
      );
    }
    return diagnostics;
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** @param {string} root */
export const runReactDoctor = (root) => {
  const started = performance.now();
  const { fix, problems } = compareWithBaseline(scan(root), readBaseline(root));
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  return problems.length === 0
    ? {
        lines: [`react-doctor: no finding beyond the baseline (${seconds}s)`],
        passed: true,
      }
    : {
        lines: [
          "react-doctor: findings beyond the baseline",
          ...problems.map((problem) => `  ${problem}`),
          `  Fix: ${fix ?? ""}`,
        ],
        passed: false,
      };
};

if (isDirectRun(import.meta.url)) {
  try {
    const { lines, passed } = runReactDoctor(repositoryRoot);
    (passed ? console.info : console.error)(lines.join("\n"));
    process.exitCode = passed ? 0 : 1;
  } catch (error) {
    console.error(
      `react-doctor: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}
