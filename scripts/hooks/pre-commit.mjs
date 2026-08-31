import console from "node:console";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { checkLintPolicy } from "../quality/lint-policy.mjs";

import { readStagedFiles } from "./staged-files.mjs";

const prettierPattern = /\.(?:c?js|css|jsonc?|jsx|mjs|mts|scss|ts|tsx|ya?ml)$/u;
const eslintPattern = /\.(?:[cm]?[jt]sx?)$/u;
const configPattern = /(?:^|\/)eslint\.config\.(?:[cm]?[jt]s)$/u;
const configNames = [
  "eslint.config.cjs",
  "eslint.config.cts",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.mts",
  "eslint.config.ts",
];

/** @param {string} path */
const isRelevantPath = (path) =>
  path !== "pnpm-lock.yaml" &&
  (prettierPattern.test(path) || path === "llms.txt");

/**
 * @typedef {Readonly<{
 *   content: string;
 *   path: string;
 * }>} StagedEntry
 */

/**
 * @typedef {Readonly<{
 *   eslint: import("eslint").ESLint;
 *   results: ReadonlyArray<import("eslint").ESLint.LintResult>;
 * }>} LintExecution
 */

/** @param {string} root */
export const readValidatedStagedEntries = (root) => {
  const findings = checkLintPolicy({ root, staged: true });
  if (findings.length > 0) throw new Error(findings.join("\n"));
  return readStagedFiles(root, { include: isRelevantPath });
};

/** @param {ReadonlyArray<StagedEntry>} entries */
const checkFormatting = async (entries) => {
  const prettier = await import("prettier");
  const candidates = entries.filter(({ path }) => prettierPattern.test(path));
  const results = await Promise.all(
    candidates.map(async ({ content, path }) => {
      const filepath = resolve(repositoryRoot, path);
      const file = await prettier.getFileInfo(filepath, {
        ignorePath: resolve(repositoryRoot, ".prettierignore"),
      });
      if (file.ignored || !file.inferredParser) return [];
      const configuration = (await prettier.resolveConfig(filepath)) ?? {};
      const passed = await prettier.check(content, {
        ...configuration,
        filepath,
      });
      return passed ? [] : [path];
    }),
  );
  const failures = results.flat();
  if (failures.length > 0) {
    throw new Error(`Prettier check failed:\n${failures.join("\n")}`);
  }
};

/** @param {string} filePath */
const lintRoot = (filePath) => {
  /** @param {string} directory */
  const findConfig = (directory) => {
    if (configNames.some((name) => existsSync(resolve(directory, name)))) {
      return directory;
    }
    const parent = dirname(directory);
    const parentPath = relative(repositoryRoot, parent);
    if (
      parent === directory ||
      parentPath.startsWith("..") ||
      isAbsolute(parentPath)
    ) {
      return repositoryRoot;
    }
    return findConfig(parent);
  };
  return findConfig(dirname(resolve(repositoryRoot, filePath)));
};

/** @param {ReadonlyArray<StagedEntry>} entries */
const groupByLintRoot = (entries) =>
  entries.reduce((groups, entry) => {
    const root = lintRoot(entry.path);
    groups.set(root, [...(groups.get(root) ?? []), entry]);
    return groups;
  }, /** @type {Map<string, ReadonlyArray<StagedEntry>>} */ (new Map()));

/** @param {Readonly<[string, ReadonlyArray<StagedEntry>]>} group */
const lintGroup = async ([cwd, entries]) => {
  const eslintModule = await import("eslint");
  const eslint = new eslintModule.ESLint({ cwd });
  const results = await Promise.all(
    entries.map(({ content, path }) =>
      eslint.lintText(content, {
        filePath: resolve(repositoryRoot, path),
        warnIgnored: false,
      }),
    ),
  );
  return { eslint, results: results.flat() };
};

/** @param {LintExecution} execution */
const formatLintFailures = async ({ eslint, results }) => {
  const failures = results.filter(
    ({ errorCount, fatalErrorCount, warningCount }) =>
      errorCount > 0 || fatalErrorCount > 0 || warningCount > 0,
  );
  if (failures.length === 0) return "";
  const formatter = await eslint.loadFormatter("stylish");
  return formatter.format(failures);
};

/** @param {ReadonlyArray<StagedEntry>} entries */
const checkLint = async (entries) => {
  const candidates = entries.filter(
    ({ path }) => eslintPattern.test(path) && !configPattern.test(path),
  );
  const groups = groupByLintRoot(candidates);
  const executions = await Promise.all([...groups].map(lintGroup));
  const outputs = await Promise.all(executions.map(formatLintFailures));
  const message = outputs.filter((output) => output.length > 0).join("\n");
  if (message.length > 0) throw new Error(message);
};

const run = async () => {
  const entries = readValidatedStagedEntries(repositoryRoot);
  if (entries.length === 0) {
    console.info("No staged files require validation.");
    return;
  }
  await checkFormatting(entries);
  await checkLint(entries);
  console.info(`Validated ${String(entries.length)} staged file(s).`);
};

if (isDirectRun(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
