import { isDirectRun } from "../../../dev/environment.mjs";
import {
  checkRulesetBaseline,
  runRulesetPrune,
} from "../../source-organization/index.mjs";
import { testQualityRuleset } from "../plugin/index.mjs";

/**
 * The repository gate behind lint-policy and the tooling test: the tree must
 * match the test-quality ledger, which never grows.
 * @param {Readonly<{ paths?: ReadonlyArray<string>; root?: string }>} [options]
 */
export const checkTestQuality = (options) =>
  checkRulesetBaseline(testQualityRuleset, options);

if (isDirectRun(import.meta.url))
  runRulesetPrune(
    testQualityRuleset,
    "Usage: node scripts/eslint/test-quality/audit/audit.mjs --prune",
  );
