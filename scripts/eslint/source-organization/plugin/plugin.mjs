import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  baselineDigest,
  baselinePath,
  makeBaselineReader,
} from "../baseline/index.mjs";
import { folderCase } from "../folder-case/index.mjs";
import { folderSize } from "../folder-size/index.mjs";
import { genericFile } from "../generic-file/index.mjs";
import { layout } from "../layout/index.mjs";
import { maxDepth } from "../max-depth/index.mjs";
import { noStutter } from "../no-stutter/index.mjs";
import { prefixCluster } from "../prefix-cluster/index.mjs";
import { scopeEntryImports } from "../scope-entry-imports/index.mjs";
import { describeSourceFile, diskFileSystem } from "../source-file/index.mjs";
import { testPairing } from "../test-pairing/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").Report} Report
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../baseline/baseline.mjs").Occurrences} Occurrences
 */

/** @type {Occurrences} */
const noBaseline = new Map();

export const pluginName = "maia-source";

/** Every source-organization rule, in reporting order. */
export const sourceRules = Object.freeze([
  layout,
  folderCase,
  genericFile,
  folderSize,
  prefixCluster,
  noStutter,
  testPairing,
  scopeEntryImports,
  maxDepth,
]);

/** @param {SourceRule} rule */
export const ruleId = (rule) => `${pluginName}/${rule.name}`;

export const ruleIds = new Set(sourceRules.map(ruleId));

export const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

/** Baseline paths are repository-relative and apply inside that repository. @param {SourceFile} source @param {string} root */
const inRepository = (source, root) =>
  source.filename ===
  posix.join(root.replaceAll("\\", "/"), source.root, source.file);

/** @param {import("eslint").Rule.RuleContext} context @param {import("eslint").AST.Program} node @param {Report} report */
const emit = (context, node, { data, loc, messageId }) => {
  context.report(
    loc === undefined ? { data, messageId, node } : { data, loc, messageId },
  );
};

/**
 * @typedef {Readonly<{ currentBaseline: () => Occurrences; root: string }>} RuleOptions
 */

/**
 * @param {SourceRule} rule
 * @param {RuleOptions & Readonly<{ context: import("eslint").Rule.RuleContext; node: import("eslint").AST.Program }>} input
 */
const lintProgram = (rule, { context, currentBaseline, node, root }) => {
  const source = describeSourceFile(context.physicalFilename);
  if (!source) return;
  // Read for every repository file, so a broken baseline fails even clean files.
  const baseline = inRepository(source, root) ? currentBaseline() : noBaseline;
  const recorded = baseline.get(ruleId(rule));
  rule
    .check({
      fileSystem: diskFileSystem,
      source,
      text: context.sourceCode.text,
    })
    .filter(
      ({ count, key, suppressible }) =>
        !(suppressible && (recorded?.get(key) ?? 0) >= count),
    )
    .forEach(({ reports }) => {
      reports.forEach((report) => {
        emit(context, node, report);
      });
    });
};

/**
 * @param {SourceRule} rule @param {RuleOptions} options
 * @returns {import("eslint").Rule.RuleModule}
 */
const toEslintRule = (rule, options) => ({
  create: (context) => ({
    ["Program"]: (node) => {
      lintProgram(rule, { ...options, context, node });
    },
  }),
  meta: {
    docs: { description: rule.description },
    messages: { ...rule.messages },
    schema: [],
    type: "problem",
  },
});

/**
 * The flat-config entry. `baselineFile` suppresses the recorded legacy counts
 * and nothing else; fixtures omit it to see every violation.
 * @param {Readonly<{ baselineFile?: string; root: string }>} options
 * @returns {import("eslint").Linter.Config}
 */
export const makeSourceOrganization = ({ baselineFile, root }) => {
  /** @type {() => Occurrences} */
  const currentBaseline =
    baselineFile === undefined
      ? () => noBaseline
      : makeBaselineReader(baselineFile, ruleIds);
  return {
    files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    plugins: {
      [pluginName]: {
        rules: Object.fromEntries(
          sourceRules.map((rule) => [
            rule.name,
            toEslintRule(rule, { currentBaseline, root }),
          ]),
        ),
      },
    },
    rules: Object.fromEntries(
      sourceRules.map((rule) => [ruleId(rule), /** @type {const} */ ("error")]),
    ),
    // ESLint hashes settings into its cache key, so a baseline change re-lints.
    settings: {
      [pluginName]: {
        baseline:
          baselineFile === undefined ? "none" : baselineDigest(baselineFile),
      },
    },
  };
};

/**
 * Additive architecture floor: preserves the shared profile's severity and ignores.
 * @type {import("eslint").Linter.Config}
 */
export const sourceOrganization = makeSourceOrganization({
  baselineFile: resolve(repositoryRoot, baselinePath),
  root: repositoryRoot,
});
