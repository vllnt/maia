import ts from "typescript";

import { effectLink, isAllowedCapability } from "../policy/index.mjs";
import {
  bindingsByName,
  nearestBinding,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../syntax/index.mjs";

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

/** @typedef {import("../syntax/syntax.mjs").Binding} Binding */
/** @typedef {ts.NumericLiteral | ts.BigIntLiteral} Literal */

/** The expression under parentheses, `as`, `satisfies`, `<T>` and `!`. @param {ts.Expression} node @returns {ts.Expression} */
const unwrap = (node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

/** A number or bigint literal's value; TypeScript leaves some bigints unnormalized (`0x12n`). @param {Literal} node */
const valueOf = (node) =>
  ts.isBigIntLiteral(node)
    ? Number(BigInt(node.text.slice(0, -1).replaceAll("_", "")))
    : Number(node.text);

/** @param {ts.Node} node @returns {node is Literal} */
const isWriteMask = (node) =>
  (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) &&
  writeMasks.has(valueOf(node));

/** Written in octal (`0o022`, `0o022n`), which reads as a permission mask. @param {Literal} node */
const isOctal = (node) => /^0o/iu.test(node.getText());

/** `x.mode`, `x["mode"]`, or either under `Number()` or `BigInt()`. @param {ts.Expression} expression @returns {boolean} */
const isModeRead = (expression) => {
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "mode";
  if (ts.isElementAccessExpression(node))
    return (
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "mode"
    );
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    (node.expression.text === "Number" || node.expression.text === "BigInt") &&
    node.arguments.length === 1 &&
    isModeRead(/** @type {ts.Expression} */ (node.arguments[0]))
  );
};

/**
 * The write-mask literal a name stands for: the initializer of the one
 * `const` the nearest scope that declares the name binds it to.
 * @param {ts.Identifier} use @param {ReadonlyMap<string, ReadonlyArray<Binding>>} byName
 * @returns {Literal | undefined}
 */
const constantMask = (use, byName) => {
  const declaration = nearestBinding(use, byName)?.declaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    !ts.isVariableDeclarationList(declaration.parent) ||
    (declaration.parent.flags & ts.NodeFlags.Const) === 0 ||
    declaration.initializer === undefined
  )
    return;
  const initializer = unwrap(declaration.initializer);
  return isWriteMask(initializer) ? initializer : undefined;
};

/**
 * The write mask one side of a `&` or `&=` tests the other side with: an
 * octal literal against anything, a decimal or hex literal against a `.mode`
 * read and nothing else, directly or through a `const`.
 * @param {ts.Expression} side @param {ts.Expression} other
 * @param {ReadonlyMap<string, ReadonlyArray<Binding>>} byName
 * @returns {Literal | undefined}
 */
const maskOf = (side, other, byName) => {
  const node = unwrap(side);
  const literal = ts.isIdentifier(node) ? constantMask(node, byName) : node;
  if (literal === undefined || !isWriteMask(literal)) return;
  return isOctal(literal) || isModeRead(other) ? literal : undefined;
};

const andOperators = new Set([
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.AmpersandEqualsToken,
]);

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) => {
  const byName = bindingsByName(tree);
  const masks = new Set(
    nodesOf(tree).flatMap((node) =>
      ts.isBinaryExpression(node) && andOperators.has(node.operatorToken.kind)
        ? [
            maskOf(node.left, node.right, byName),
            maskOf(node.right, node.left, byName),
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
    'In services/node/src, testing/ helpers included and test files out of scope, ownershipProblem() in runtime/process/resource/launch/private-group.ts alone decides who may write a path. The rule reads syntax: it sees 0o022, 0o020 or 0o002, as numbers or bigints, written in octal as an operand of `&` or `&=`, the same values in another base only against a `.mode` read (also `["mode"]`, `Number()` or `BigInt()`), and either one through the `const` the nearest scope binds, under parentheses, `as`, `satisfies`, `<T>` or `!`. Private-file masks (0o077, 0o777, 0o111, 0o1000) are a different rule and are not reported.',
  exempts: (file, id) => isAllowedCapability(file, `write-mask/${id}`),
  inspect,
  messages: {
    inlineMask: `Call ownershipProblem() from runtime/process/resource/launch/private-group.ts to decide who may write a path; an inline group/other write mask drifts from it (umask 002 private groups) (${effectLink("writeMasks")}).`,
  },
  name: "write-mask",
});
