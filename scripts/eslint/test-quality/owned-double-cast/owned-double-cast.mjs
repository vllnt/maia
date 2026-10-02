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

/** Every name a type or declaration refers to, type queries included. @param {ts.Node} root @returns {ReadonlyArray<string>} */
const referencedNames = (root) =>
  [root, ...nodesOf(root)].flatMap((node) => {
    if (ts.isTypeReferenceNode(node)) return [rootName(node.typeName) ?? ""];
    if (ts.isTypeQueryNode(node)) return [rootName(node.exprName) ?? ""];
    return ts.isExpressionWithTypeArguments(node)
      ? [rootName(node.expression) ?? ""]
      : [];
  });

/** The type aliases and interfaces the test file declares, by name. @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ts.Node>} */
const localTypes = (tree) =>
  new Map(
    nodesOf(tree).flatMap((node) =>
      ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)
        ? [/** @type {const} */ ([node.name.text, node])]
        : [],
    ),
  );

/**
 * @typedef {Readonly<{ imports: ReadonlyMap<string, ImportBinding>; local: ReadonlyMap<string, ts.Node> }>} Names
 */

/**
 * Whether a name stands for owned code: imported from a relative, `@/` or
 * `@maiaos/*` module, or a local type built from such a name. A local shape
 * of plain data (a SQLite row) and the OS or vendor aliases the policy lists
 * are not owned.
 * @param {string} name @param {Names} names @param {ReadonlySet<string>} [seen]
 * @returns {boolean}
 */
const isOwnedName = (name, names, seen = new Set()) => {
  if (Object.hasOwn(testQualityPolicy.facilityTypes, name) || seen.has(name))
    return false;
  const binding = names.imports.get(name);
  if (binding !== undefined) return isOwnedModule(binding.module);
  const declaration = names.local.get(name);
  return (
    declaration !== undefined &&
    referencedNames(declaration).some((referenced) =>
      isOwnedName(referenced, names, new Set([...seen, name])),
    )
  );
};

/**
 * Test runners and Effect build doubles; a cast of their values is a stub,
 * not a description of vendor typings.
 * @param {string} module
 */
const isDoubleFactory = (module) =>
  ["@effect/vitest", "effect", "node:test", "vitest"].includes(module) ||
  module.startsWith("effect/") ||
  module.startsWith("@effect/");

/** A value from a third-party module other than a double factory: the cast describes vendor typings, not owned code. @param {ts.Expression} value @param {ReadonlyMap<string, ImportBinding>} imports */
const isVendorValue = (value, imports) => {
  const root = valueRoot(value);
  const module = root === undefined ? undefined : imports.get(root)?.module;
  return (
    module !== undefined && !isOwnedModule(module) && !isDoubleFactory(module)
  );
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
  const names = { imports: importBindings(tree), local: localTypes(tree) };
  return nodesOf(tree).flatMap((node) => {
    const assertion = doubleAssertion(node);
    if (
      assertion === undefined ||
      isVendorValue(assertion.value, names.imports) ||
      !referencedNames(assertion.type).some((name) => isOwnedName(name, names))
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
