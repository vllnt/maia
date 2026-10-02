import { isAllowedCapability } from "../policy/index.mjs";
import { isApplicationSource, syntaxRule } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxRule} SyntaxRule
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxRuleDefinition} SyntaxRuleDefinition
 */

/**
 * An Effect boundary rule: it covers application code in a workspace `src/`
 * (not tests or `testing/` support) and exempts the `rule/messageId`
 * capabilities the policy allows an adapter file, and no others.
 * @param {SyntaxRuleDefinition} definition @returns {SyntaxRule}
 */
export const applicationRule = (definition) =>
  syntaxRule({
    ...definition,
    applies: isApplicationSource,
    exempts: (file, messageId) =>
      isAllowedCapability(file, `${definition.name}/${messageId}`),
  });
