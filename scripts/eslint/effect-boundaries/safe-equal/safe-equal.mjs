import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

const rawName = "timingSafeEqual";

/**
 * Where code reaches the raw compare: an import of the name (renamed or
 * not), a member `crypto.timingSafeEqual`, or `crypto["timingSafeEqual"]`.
 * @param {ts.Node} node @returns {boolean}
 */
const reachesRawCompare = (node) =>
  (ts.isImportSpecifier(node) &&
    (node.propertyName ?? node.name).text === rawName) ||
  (ts.isPropertyAccessExpression(node) && node.name.text === rawName) ||
  (ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression) &&
    node.argumentExpression.text === rawName);

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) =>
  nodesOf(tree)
    .filter(reachesRawCompare)
    .map((node) => reportAt(tree, node, "rawTimingSafeEqual"));

export const safeEqual = applicationRule({
  description:
    "Secrets, proofs and digests compare through one constant-time helper, `safeEqual` in services/node/src/safe-equal, which checks the byte lengths first. A raw `timingSafeEqual` throws on unequal lengths, and a guard on `.length` counts UTF-16 units, not the bytes it compares. The rule reads syntax: it sees an import of `timingSafeEqual`, renamed or not, and the member `timingSafeEqual` reached with a dot or a string. It misses a reference held under another name after a destructuring of the module.",
  inspect,
  messages: {
    rawTimingSafeEqual: `Use safeEqual from safe-equal, which checks the byte lengths first; a raw timingSafeEqual throws on unequal lengths (${effectLink("safeEqual")}).`,
  },
  name: "safe-equal",
});
