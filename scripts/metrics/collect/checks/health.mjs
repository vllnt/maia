import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { measured, unavailable } from "./measurement.mjs";

/**
 * Codebase health counts read from tracked sources: dependencies per
 * package, the lint and source-organization baselines, and the tests each
 * package declares. Test counts are static: a `test.each` table counts once
 * and a test built in a loop not at all, so they trend, never gate.
 */

/** @typedef {import("../../snapshot/index.mjs").Measurement} Measurement */
/** @typedef {Readonly<{ name: string; path: string }>} WorkspacePackage */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {string} path @returns {Record<string, unknown>} */
const readJsonRecord = (path) => {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed)) throw new TypeError(`${path} is not a JSON object.`);
  return parsed;
};

/** @param {unknown} section */
const countKeys = (section) =>
  isRecord(section) ? Object.keys(section).length : 0;

/**
 * The workspace packages plus the repository root, whose devDependencies
 * serve the tooling.
 * @param {string} root @param {ReadonlyArray<WorkspacePackage>} workspaces
 * @returns {ReadonlyArray<Measurement>}
 */
export const dependencyCounts = (root, workspaces) =>
  [{ name: "maia-os", path: "." }, ...workspaces].flatMap(({ name, path }) => {
    const manifest = readJsonRecord(join(root, path, "package.json"));
    return [
      measured(
        "dependencies.production",
        countKeys(manifest.dependencies) +
          countKeys(manifest.optionalDependencies),
        name,
      ),
      measured(
        "dependencies.development",
        countKeys(manifest.devDependencies),
        name,
      ),
    ];
  });

const baselinePath = "scripts/quality/lint-policy/lint-policy-baseline.json";

/** The occurrence count of each source-organization entry. @param {Record<string, unknown>} baseline */
const sourceOrganizationCounts = (baseline) =>
  (isRecord(baseline.sourceOrganization)
    ? Object.values(baseline.sourceOrganization)
    : []
  ).flatMap((paths) =>
    isRecord(paths)
      ? Object.values(paths).filter((value) => typeof value === "number")
      : [],
  );

/** @param {string} root @returns {ReadonlyArray<Measurement>} */
export const baselineCounts = (root) => {
  const path = join(root, baselinePath);
  if (!existsSync(path)) {
    return [
      "source.baseline.entries",
      "source.baseline.occurrences",
      "lint.baseline.findings",
    ].map((metric) => unavailable(metric, `${baselinePath} is missing`));
  }
  const baseline = readJsonRecord(path);
  const counts = sourceOrganizationCounts(baseline);
  return [
    measured("source.baseline.entries", counts.length),
    measured(
      "source.baseline.occurrences",
      counts.reduce((total, value) => total + value, 0),
    ),
    measured(
      "lint.baseline.findings",
      Array.isArray(baseline.findings) ? baseline.findings.length : 0,
    ),
  ];
};

/**
 * The ledger occurrences a metric counts per package: every Effect-boundary
 * entry except the harness literals (an executor-registry gap, not an Effect
 * gap), and the test-quality entries of the rules that reject mocks of owned
 * code.
 */
const ledgerMetrics = [
  {
    metric: "effect.gaps",
    rules: (/** @type {string} */ rule) =>
      rule.startsWith("maia-effect/") && rule !== "maia-effect/harness-literal",
    section: "effectBoundaries",
  },
  {
    metric: "tests.owned_mocks",
    rules: (/** @type {string} */ rule) =>
      rule === "maia-test/owned-module-mock" ||
      rule === "maia-test/owned-double-cast",
    section: "testQuality",
  },
];

/**
 * Occurrences per workspace package from the rule ledgers of the lint-policy
 * baseline; a package without entries counts 0.
 * @param {string} root @param {ReadonlyArray<WorkspacePackage>} workspaces
 * @returns {ReadonlyArray<Measurement>}
 */
export const ledgerCounts = (root, workspaces) => {
  const path = join(root, baselinePath);
  const baseline = existsSync(path) ? readJsonRecord(path) : undefined;
  return ledgerMetrics.flatMap(({ metric, rules, section }) => {
    const ledger = baseline?.[section];
    if (!isRecord(ledger))
      return [unavailable(metric, `${baselinePath} has no ${section} section`)];
    const entries = Object.entries(ledger)
      .filter(([rule]) => rules(rule))
      .flatMap(([, paths]) => (isRecord(paths) ? Object.entries(paths) : []));
    return workspaces.map(({ name, path: directory }) =>
      measured(
        metric,
        entries
          .filter(([key]) => key.startsWith(`${directory}/`))
          .reduce(
            (total, [, count]) =>
              total + (typeof count === "number" ? count : 0),
            0,
          ),
        name,
      ),
    );
  });
};

const testFilePattern = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const skippedDirectories = new Set([
  ".artifacts",
  ".cache",
  ".expo",
  ".test-dist",
  ".turbo",
  "dist",
  "fixtures",
  "gen",
  "node_modules",
  "target",
]);

/** @param {string} directory @returns {ReadonlyArray<string>} */
const testFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name)
        ? []
        : testFiles(join(directory, entry.name));
    }
    return entry.isFile() && testFilePattern.test(entry.name)
      ? [join(directory, entry.name)]
      : [];
  });

const declaredPattern =
  /(?<![\w$.])(?:it|test)(?:\.(?:concurrent|each|only|runIf|skip|skipIf|todo)(?:\([^)]*\))?)*\s*\(/gu;
const skippedPatterns = [
  /(?<![\w$.])(?:describe|it|test)\.(?:skip|todo)\b/gu,
  /(?<![\w$.])x(?:describe|it|test)\s*\(/gu,
  /\b(?:skip|todo)\s*:\s*true\b/gu,
];
const conditionalPatterns = [
  /\.(?:runIf|skipIf)\s*\(/gu,
  /\bskip\s*:\s*(?!true\b|false\b|undefined\b)[\w!(]/gu,
];

/** @param {string} content @param {ReadonlyArray<RegExp>} patterns */
const countMatches = (content, patterns) =>
  patterns.reduce(
    (total, pattern) => total + [...content.matchAll(pattern)].length,
    0,
  );

/**
 * Static test counts in one source: declared cases, skipped or todo cases,
 * and cases that run under a condition.
 * @param {string} content
 */
export const countTests = (content) => ({
  conditional: countMatches(content, conditionalPatterns),
  declared: countMatches(content, [declaredPattern]),
  skipped: countMatches(content, skippedPatterns),
});

/**
 * Test counts per workspace package, plus the repository tooling under
 * `scripts/`.
 * @param {string} root @param {ReadonlyArray<WorkspacePackage>} workspaces
 * @returns {ReadonlyArray<Measurement>}
 */
export const testCounts = (root, workspaces) =>
  [...workspaces, { name: "scripts", path: "scripts" }].flatMap(
    ({ name, path }) => {
      const files = testFiles(join(root, path));
      const totals = files
        .map((file) => countTests(readFileSync(file, "utf8")))
        .reduce(
          (sum, counts) => ({
            conditional: sum.conditional + counts.conditional,
            declared: sum.declared + counts.declared,
            skipped: sum.skipped + counts.skipped,
          }),
          { conditional: 0, declared: 0, skipped: 0 },
        );
      return [
        measured("tests.files", files.length, name),
        measured("tests.declared", totals.declared, name),
        measured("tests.skipped", totals.skipped, name),
        measured("tests.conditional", totals.conditional, name),
      ];
    },
  );
