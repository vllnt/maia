import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { isGlobalMember, nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

const builtInErrors = new Set([
  "AggregateError",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

/** The built-in error a class extends, if any. @param {ts.ClassLikeDeclaration} node */
const extendedError = (node) => {
  const base = node.heritageClauses
    ?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
    ?.types.at(0)?.expression;
  if (base === undefined) return;
  if (ts.isIdentifier(base))
    return builtInErrors.has(base.text) ? base.text : undefined;
  return ts.isPropertyAccessExpression(base) &&
    builtInErrors.has(base.name.text) &&
    isGlobalMember(base, base.name.text)
    ? base.name.text
    : undefined;
};

/** @param {ts.SourceFile} tree @param {ts.Node} node @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node) => {
  if (!ts.isClassDeclaration(node) && !ts.isClassExpression(node)) return [];
  const base = extendedError(node);
  return base === undefined
    ? []
    : [
        reportAt(tree, node.name ?? node, {
          data: { base, name: node.name?.text ?? "this class" },
          messageId: "errorClass",
        }),
      ];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  nodesOf(tree).flatMap((node) => inspectNode(tree, node));

export const errorClasses = applicationRule({
  description:
    "Application failures are tagged errors in the Effect error channel, not classes that extend the built-in Error.",
  inspect,
  messages: {
    errorClass: `Declare {{name}} with Data.TaggedError or Schema.TaggedError instead of extending {{base}}, and fail with it through the Effect error channel (${effectLink("errors")}).`,
  },
  name: "error-classes",
});
