import ts from "typescript";

import { effectLink, isAllowedCapability } from "../policy/index.mjs";
import { nodesOf, reportAt, syntaxRule } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 * @typedef {import("../../source-organization/source-file/source-file.mjs").SourceFile} SourceFile
 */

/** The group write, other write and both bits: 0o020, 0o002 and 0o022. */
const writeMasks = new Set([0o002, 0o020, 0o022]);

/**
 * Node source other than tests: `testing/` support counts, because a helper
 * that checks a path's writers can drift from the rule as much as a module.
 * @param {SourceFile} source
 */
const isNodeSource = (source) =>
  source.workspace === "services/node" &&
  source.root === "services/node/src" &&
  !source.name.declaration &&
  !source.name.test;

/** @param {ts.Expression} node @returns {ts.Expression} */
const unwrap = (node) =>
  ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/** @param {ts.Node} node @returns {node is ts.NumericLiteral} */
const isWriteMask = (node) =>
  ts.isNumericLiteral(node) && writeMasks.has(Number(node.text));

/** Written in octal (`0o022`), which reads as a permission mask. @param {ts.NumericLiteral} node */
const isOctal = (node) => /^0o/iu.test(node.getText());

/** `x.mode`, `(x.mode)` or `Number(x.mode)`. @param {ts.Expression} expression @returns {boolean} */
const isModeRead = (expression) => {
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "mode";
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Number" &&
    node.arguments.length === 1 &&
    isModeRead(/** @type {ts.Expression} */ (node.arguments[0]))
  );
};

/**
 * The write-mask literal that initializes each `const` of the file.
 * @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ts.NumericLiteral>}
 */
const constantMasks = (tree) =>
  new Map(
    nodesOf(tree).flatMap((node) =>
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ts.isVariableDeclarationList(node.parent) &&
      (node.parent.flags & ts.NodeFlags.Const) !== 0 &&
      node.initializer !== undefined &&
      isWriteMask(unwrap(node.initializer))
        ? [
            /** @type {const} */ ([
              node.name.text,
              /** @type {ts.NumericLiteral} */ (unwrap(node.initializer)),
            ]),
          ]
        : [],
    ),
  );

/**
 * The write mask one side of a `&` tests the other side with: an octal
 * literal against anything, a decimal or hex literal against a `.mode`
 * read and nothing else, directly or through a `const`.
 * @param {ts.Expression} side @param {ts.Expression} other
 * @param {ReadonlyMap<string, ts.NumericLiteral>} constants
 * @returns {ts.NumericLiteral | undefined}
 */
const maskOf = (side, other, constants) => {
  const node = unwrap(side);
  const literal = ts.isIdentifier(node) ? constants.get(node.text) : node;
  if (literal === undefined || !isWriteMask(literal)) return;
  return isOctal(literal) || isModeRead(other) ? literal : undefined;
};

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) => {
  const constants = constantMasks(tree);
  const masks = new Set(
    nodesOf(tree).flatMap((node) =>
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandToken
        ? [
            maskOf(node.left, node.right, constants),
            maskOf(node.right, node.left, constants),
          ].filter((mask) => mask !== undefined)
        : [],
    ),
  );
  return [...masks].map((mask) => reportAt(tree, mask, "inlineMask"));
};

/** Group and other write masks outside the one owner of the rule. */
export const writeMask = syntaxRule({
  applies: isNodeSource,
  description:
    "In services/node/src, testing/ helpers included and test files out of scope, ownershipProblem() in runtime/process/resource/launch/private-group.ts alone decides who may write a path. The rule reads syntax: it sees 0o022, 0o020 or 0o002 written in octal as an operand of `&`, the same values in decimal or hex only against a `.mode` read, and either one through a `const`. Private-file masks (0o077, 0o777, 0o111, 0o1000) are a different rule and are not reported.",
  exempts: (file, id) => isAllowedCapability(file, `write-mask/${id}`),
  inspect,
  messages: {
    inlineMask: `Call ownershipProblem() from runtime/process/resource/launch/private-group.ts to decide who may write a path; an inline group/other write mask drifts from it (umask 002 private groups) (${effectLink("writeMasks")}).`,
  },
  name: "write-mask",
});
