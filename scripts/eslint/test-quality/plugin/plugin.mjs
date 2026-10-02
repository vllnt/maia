import { resolve } from "node:path";

import {
  baselinePath,
  makeRulesetConfig,
  repositoryRoot,
} from "../../source-organization/index.mjs";
import { ownedDoubleCast } from "../owned-double-cast/index.mjs";
import { ownedModuleMock } from "../owned-module-mock/index.mjs";
import { testLink } from "../policy/index.mjs";
import { testSleep } from "../test-sleep/index.mjs";

/**
 * @typedef {import("../../source-organization/plugin/plugin.mjs").Ruleset} Ruleset
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").SyntaxRule} SyntaxRule
 */

export const pluginName = "maia-test";

/** Every test-quality rule, in reporting order. @type {ReadonlyArray<SyntaxRule>} */
export const testRules = Object.freeze([
  ownedModuleMock,
  ownedDoubleCast,
  testSleep,
]);

/** @type {Ruleset} */
export const testQualityRuleset = Object.freeze({
  ledger: Object.freeze({
    link: testLink("baseline"),
    section: "testQuality",
    title: "Test-quality baseline",
  }),
  name: pluginName,
  rules: testRules,
});

/**
 * The flat-config entry; fixtures omit `baselineFile` to see every violation.
 * @param {Readonly<{ baselineFile?: string; root: string }>} options
 * @returns {import("eslint").Linter.Config}
 */
export const makeTestQuality = (options) =>
  makeRulesetConfig(testQualityRuleset, options);

/**
 * Test-quality floor at error severity over tests and `testing/` support;
 * the lint-policy baseline holds the legacy counts, which never grow.
 * @type {import("eslint").Linter.Config}
 */
export const testQuality = makeTestQuality({
  baselineFile: resolve(repositoryRoot, baselinePath),
  root: repositoryRoot,
});
