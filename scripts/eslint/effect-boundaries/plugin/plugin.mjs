import { resolve } from "node:path";

import {
  baselinePath,
  makeRulesetConfig,
  repositoryRoot,
} from "../../source-organization/index.mjs";
import { ambientReads } from "../ambient-reads/index.mjs";
import { consoleOutput } from "../console-output/index.mjs";
import { errorClasses } from "../error-classes/index.mjs";
import { eventJournalReads } from "../event-journal-reads/index.mjs";
import { harnessLiteral } from "../harness-literal/index.mjs";
import { immediateTransaction } from "../immediate-transaction/index.mjs";
import { moduleState } from "../module-state/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { promiseOrchestration } from "../promise-orchestration/index.mjs";
import { rawGlobals } from "../raw-globals/index.mjs";
import { recursiveLoop } from "../recursive-loop/index.mjs";
import { restrictedImports } from "../restricted-imports/index.mjs";
import { safeEqual } from "../safe-equal/index.mjs";
import { sqlRowAssertion } from "../sql-row-assertion/index.mjs";
import { sqliteImport, sqliteTypeImport } from "../sqlite-import/index.mjs";

/**
 * @typedef {import("../../source-organization/plugin/plugin.mjs").Ruleset} Ruleset
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxRule} SyntaxRule
 */

export const pluginName = "maia-effect";

/** Every Effect boundary rule, in reporting order. @type {ReadonlyArray<SyntaxRule>} */
export const effectRules = Object.freeze([
  promiseOrchestration,
  restrictedImports,
  rawGlobals,
  recursiveLoop,
  ambientReads,
  moduleState,
  errorClasses,
  consoleOutput,
  sqlRowAssertion,
  immediateTransaction,
  sqliteImport,
  sqliteTypeImport,
  eventJournalReads,
  harnessLiteral,
  safeEqual,
]);

/** @type {Ruleset} */
export const effectBoundariesRuleset = Object.freeze({
  ledger: Object.freeze({
    link: effectLink("baseline"),
    section: "effectBoundaries",
    title: "Effect-boundary baseline",
  }),
  name: pluginName,
  rules: effectRules,
});

/**
 * The flat-config entry; fixtures omit `baselineFile` to see every violation.
 * @param {Readonly<{ baselineFile?: string; root: string }>} options
 * @returns {import("eslint").Linter.Config}
 */
export const makeEffectBoundaries = (options) =>
  makeRulesetConfig(effectBoundariesRuleset, options);

/**
 * Additive Effect floor at error severity; the lint-policy baseline holds
 * the legacy counts, which never grow.
 * @type {import("eslint").Linter.Config}
 */
export const effectBoundaries = makeEffectBoundaries({
  baselineFile: resolve(repositoryRoot, baselinePath),
  root: repositoryRoot,
});
