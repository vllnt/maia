import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  baselineDigest,
  baselinePath,
  makeBaselineReader,
  sourceOrganizationLedger,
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
 * @typedef {import("../baseline/baseline.mjs").Ledger} Ledger
 * @typedef {import("../baseline/baseline.mjs").Occurrences} Occurrences
 */

/**
 * A named ESLint plugin of source rules whose legacy violations live in one
 * ledger of the lint-policy baseline, which never grows.
 * @typedef {Readonly<{ ledger: Ledger; name: string; rules: ReadonlyArray<SourceRule> }>} Ruleset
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

/** @type {Ruleset} */
export const sourceOrganizationRuleset = Object.freeze({
  ledger: sourceOrganizationLedger,
  name: pluginName,
  rules: sourceRules,
});

/** @param {Ruleset} ruleset @param {SourceRule} rule */
export const rulesetRuleId = (ruleset, rule) => `${ruleset.name}/${rule.name}`;

/** @param {Ruleset} ruleset */
export const rulesetRuleIds = (ruleset) =>
  new Set(ruleset.rules.map((rule) => rulesetRuleId(ruleset, rule)));

/** @param {SourceRule} rule */
export const ruleId = (rule) => rulesetRuleId(sourceOrganizationRuleset, rule);

export const ruleIds = rulesetRuleIds(sourceOrganizationRuleset);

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
 * @typedef {Readonly<{ currentBaseline: () => Occurrences; id: string; root: string }>} RuleOptions
 */

/**
 * @param {SourceRule} rule
 * @param {RuleOptions & Readonly<{ context: import("eslint").Rule.RuleContext; node: import("eslint").AST.Program }>} input
 */
const lintProgram = (rule, { context, currentBaseline, id, node, root }) => {
  const source = describeSourceFile(context.physicalFilename);
  if (!source) return;
  // Read for every repository file, so a broken baseline fails even clean files.
  const baseline = inRepository(source, root) ? currentBaseline() : noBaseline;
  const recorded = baseline.get(id);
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
 * @param {Ruleset} ruleset
 * @param {Omit<RuleOptions, "id">} options
 * @returns {Record<string, import("eslint").Rule.RuleModule>}
 */
const eslintRules = (ruleset, options) =>
  Object.fromEntries(
    ruleset.rules.map((rule) => [
      rule.name,
      toEslintRule(rule, { ...options, id: rulesetRuleId(ruleset, rule) }),
    ]),
  );

/**
 * The flat-config entry of a ruleset. `baselineFile` suppresses the counts
 * recorded in the ruleset's ledger and nothing else; fixtures omit it to see
 * every violation.
 * @param {Ruleset} ruleset
 * @param {Readonly<{ baselineFile?: string; root: string }>} options
 * @returns {import("eslint").Linter.Config}
 */
export const makeRulesetConfig = (ruleset, { baselineFile, root }) => {
  /** @type {() => Occurrences} */
  const currentBaseline =
    baselineFile === undefined
      ? () => noBaseline
      : makeBaselineReader(
          baselineFile,
          rulesetRuleIds(ruleset),
          ruleset.ledger,
        );
  return {
    files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    plugins: {
      [ruleset.name]: {
        rules: eslintRules(ruleset, { currentBaseline, root }),
      },
    },
    rules: Object.fromEntries(
      ruleset.rules.map((rule) => [
        rulesetRuleId(ruleset, rule),
        /** @type {const} */ ("error"),
      ]),
    ),
    // ESLint hashes settings into its cache key, so a baseline change re-lints.
    settings: {
      [ruleset.name]: {
        baseline:
          baselineFile === undefined ? "none" : baselineDigest(baselineFile),
      },
    },
  };
};

/**
 * The source-organization flat-config entry.
 * @param {Readonly<{ baselineFile?: string; root: string }>} options
 * @returns {import("eslint").Linter.Config}
 */
export const makeSourceOrganization = (options) =>
  makeRulesetConfig(sourceOrganizationRuleset, options);

/**
 * Additive architecture floor: preserves the shared profile's severity and ignores.
 * @type {import("eslint").Linter.Config}
 */
export const sourceOrganization = makeSourceOrganization({
  baselineFile: resolve(repositoryRoot, baselinePath),
  root: repositoryRoot,
});
