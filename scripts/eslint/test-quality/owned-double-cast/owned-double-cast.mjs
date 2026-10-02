import ts from "typescript";

import {
  importBindings,
  isOwnedModule,
  isTestSource,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../../effect-boundaries/index.mjs";
import { testLink, testQualityPolicy } from "../policy/index.mjs";

/**
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").Report} Report
 * @typedef {import("../../effect-boundaries/syntax/syntax.mjs").ImportBinding} ImportBinding
 */

const maximumTypeText = 80;

/** @param {ts.Expression} expression @returns {ts.Expression} */
const unwrap = (expression) =>
  ts.isParenthesizedExpression(expression)
    ? unwrap(expression.expression)
    : expression;

/**
 * `x as unknown as T` or `<T><unknown>x`: the value forced through `unknown`
 * and the target type.
 * @param {ts.Node} node
 * @returns {Readonly<{ type: ts.TypeNode; value: ts.Expression }> | undefined}
 */
const doubleAssertion = (node) => {
  if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return;
  const inner = unwrap(node.expression);
  return (ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner)) &&
    inner.type.kind === ts.SyntaxKind.UnknownKeyword
    ? { type: node.type, value: unwrap(inner.expression) }
    : undefined;
};

/** The identifier a value expression starts from: `a`, `a.b`, `a()` or `a.b()`. @param {ts.Expression} expression @returns {string | undefined} */
const valueRoot = (expression) => {
  if (ts.isIdentifier(expression)) return expression.text;
  return ts.isPropertyAccessExpression(expression) ||
    ts.isCallExpression(expression)
    ? valueRoot(expression.expression)
    : undefined;
};

/** The leftmost name of `A` or `A.B.C`. @param {ts.EntityName | ts.Expression} name @returns {string | undefined} */
const rootName = (name) => {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isQualifiedName(name)) return rootName(name.left);
  return ts.isPropertyAccessExpression(name)
    ? rootName(name.expression)
    : undefined;
};

/** Every name a type refers to, type queries included. @param {ts.TypeNode} type @returns {ReadonlyArray<string>} */
const referencedNames = (type) =>
  [type, ...nodesOf(type)].flatMap((node) => {
    if (ts.isTypeReferenceNode(node)) return [rootName(node.typeName) ?? ""];
    if (ts.isTypeQueryNode(node)) return [rootName(node.exprName) ?? ""];
    return ts.isExpressionWithTypeArguments(node)
      ? [rootName(node.expression) ?? ""]
      : [];
  });

/** Types and values the test file declares itself, which it owns. @param {ts.SourceFile} tree */
const locallyDeclared = (tree) =>
  new Set(
    nodesOf(tree).flatMap((node) =>
      (ts.isTypeAliasDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isFunctionDeclaration(node)) &&
      node.name !== undefined
        ? [node.name.text]
        : [],
    ),
  );

/**
 * The first owned name the target type refers to: imported from a relative,
 * `@/` or `@maiaos/*` module, or declared in the test file. Owned aliases of
 * an OS or vendor facility that the policy lists do not count.
 * @param {ts.TypeNode} type @param {ReadonlyMap<string, ImportBinding>} imports @param {ReadonlySet<string>} local
 */
const ownedName = (type, imports, local) =>
  referencedNames(type).find(
    (name) =>
      !Object.hasOwn(testQualityPolicy.facilityTypes, name) &&
      (local.has(name) || isOwnedModule(imports.get(name)?.module ?? "/")),
  );

/** A value imported from a third-party module: the cast describes vendor typings, not owned code. @param {ts.Expression} value @param {ReadonlyMap<string, ImportBinding>} imports */
const isVendorValue = (value, imports) => {
  const root = valueRoot(value);
  const module = root === undefined ? undefined : imports.get(root)?.module;
  return module !== undefined && !isOwnedModule(module);
};

/** @param {ts.SourceFile} tree @param {ts.TypeNode} type */
const describeType = (tree, type) => {
  const text = type.getText(tree).replaceAll(/\s+/gu, " ");
  return text.length > maximumTypeText
    ? `${text.slice(0, maximumTypeText - 1)}…`
    : text;
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const imports = importBindings(tree);
  const local = locallyDeclared(tree);
  return nodesOf(tree).flatMap((node) => {
    const assertion = doubleAssertion(node);
    if (
      assertion === undefined ||
      isVendorValue(assertion.value, imports) ||
      ownedName(assertion.type, imports, local) === undefined
    )
      return [];
    return [
      reportAt(tree, node, {
        data: { type: describeType(tree, assertion.type) },
        messageId: "ownedCast",
      }),
    ];
  });
};

export const ownedDoubleCast = syntaxRule({
  applies: isTestSource,
  description:
    "Tests never force a value into an owned type with a double assertion; they build the real implementation or real data.",
  inspect,
  messages: {
    ownedCast: `Do not force a value into the owned type {{type}} with \`as unknown as\`: build the real implementation (createLocalNodeClient over a scripted transport, real SQLite, an Effect test Layer), give the code a narrow typed port, or pass malformed input to its decoder as unknown (${testLink("doubles")}).`,
  },
  name: "owned-double-cast",
});
